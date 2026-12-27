import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { AsyncLocalStorage } from 'node:async_hooks';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { createFakePluginHost } from '@get-bb/plugin-sdk/testing';
import { registerPlugin } from './server.js';
import { captureManagerScope } from './manager-scope.js';

// Characterize the installed host, not a proposed scope resolver. No server,
// provider, working database or installed plugin is invoked by these tests.
const appRoot = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, 'Programs/bb/resources/app.asar.unpacked/node_modules/bb-app')
  : '';
const mapPath = join(appRoot, 'server/dist/start-server.js.map');
const available = !!appRoot && existsSync(mapPath);
type InstalledMap = { sources: string[]; sourcesContent: string[] };
const sourceMap: InstalledMap | null = available ? JSON.parse(readFileSync(mapPath, 'utf8')) : null;
// Refresh this explicit baseline only after auditing the new host/SDK contracts.
const auditBaseline: {bbVersion:string;pluginSdkVersion:string} = JSON.parse(
  readFileSync(new URL('./audit-baseline.json', import.meta.url), 'utf8'),
);

function source(suffix: string): string {
  const matches = sourceMap!.sources.flatMap((name, i) => name.endsWith(suffix) ? [i] : []);
  expect(matches).toHaveLength(1);
  return sourceMap!.sourcesContent[matches[0]];
}

function load(text: string, modules: Record<string, unknown>): any {
  const output = ts.transpileModule(text, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    reportDiagnostics: true,
  });
  expect(output.diagnostics?.filter(x => x.category === ts.DiagnosticCategory.Error)).toEqual([]);
  const module = { exports: {} };
  runInNewContext(output.outputText, {
    module, exports: module.exports, TextEncoder, ReadableStream, Response,
    AbortController, AbortSignal,
    require: (name: string) => {
      if (!(name in modules)) throw new Error(`Unstubbed dependency: ${name}`);
      return modules[name];
    },
  });
  return module.exports;
}

function routeFixture(managerId = 'manager-fixture') {
  const calls: Array<{ input: unknown; ctx: any }> = [];
  const Registry = load(source('/services/plugins/plugin-tool-calls.ts'), {
    'node:async_hooks': { AsyncLocalStorage },
  }).PluginToolCallRegistry;
  const registry = new Registry({ logger: { info() {}, warn() {} } });
  let handler!: (context: unknown, payload: unknown) => Promise<Response>;
  const route = load(source('/internal/tool-calls.ts'), {
    '@bb/host-daemon-contract': {
      hostDaemonToolCallRequestSchema: {},
      typedRoutes: () => ({ post: (_path: string, _schema: unknown, fn: typeof handler) => { handler = fn; } }),
    },
    '../errors.js': { ApiError: Error },
    '../services/lib/entity-lookup.js': {
      requireThreadEnvironment: () => ({ environment: { hostId: 'host-fixture' }, thread: { id: managerId, projectId: 'project-fixture' } }),
    },
    '../services/plugins/thread-tool-call.js': load(source('/services/plugins/thread-tool-call.ts'), {
      './plugin-agent-contributions.js': {
        findPluginAgentTool: () => ({ pluginId: 'delegation-router', record: {} }),
        invokePluginAgentTool: async (_tool: unknown, args: { input: unknown; ctx: any }) => {
          calls.push(args);
          return { success: true, contentItems: [{ type: 'inputText', text: 'fixture only' }] };
        },
      },
      './detached-tool-result-delivery.js': {
        deliverDetachedToolResult: () => { throw new Error('Unexpected detached delivery'); },
      },
      './plugin-tool-calls.js': { requirePluginToolCallRegistry: () => registry },
    }),
    '../services/threads/thread-environment-directory.js': {
      UPDATE_ENVIRONMENT_DIRECTORY_TOOL_NAME: 'update_environment_directory',
    },
    './session-state.js': { requireAuthenticatedDaemonSession: () => ({ hostId: 'host-fixture' }) },
  });
  route.registerInternalToolCallRoutes({}, { db: {} });
  const invoke = async (turnId: string, callId: string) => {
    const response = await handler({ req: { raw: { signal: new AbortController().signal } } }, {
      sessionId: 'session-fixture', threadId: 'manager-fixture', turnId, callId,
      tool: 'delegate_research', arguments: { task: 'Same text', expectedOutput: 'Facts' },
    });
    expect((await response.json()).success).toBe(true);
  };
  return { calls, invoke };
}

it('captures the unchanged baseline tool, refusal envelope and temporary ledger', async () => {
  const host = createFakePluginHost({ pluginId: 'delegation-router' });
  try {
    await registerPlugin(host.bb);
    const tool = host.harness.registrations.agentTools[0];
    expect(tool.name).toBe('delegate_research');
    expect(tool.parse({ task: 'Task', expectedOutput: 'Facts', promptExecutionId: 'untrusted' }).ok).toBe(false);
    const result = JSON.parse(await host.harness.behavior.callAgentTool('delegate_research', {
      task: 'Task', expectedOutput: 'Facts',
    }, { threadId: 'manager-fixture', projectId: 'project-fixture' }) as string);
    expect(result).toMatchObject({ status: 'error', error: { code: 'role_or_workspace_denied' } });
    expect(Object.keys(result).sort()).toEqual([
      'error', 'findings', 'model', 'modelEvidence', 'reasoning', 'references',
      'status', 'tokenUsage', 'truncated', 'uncertainties', 'workerThreadId',
    ]);
    const db = host.bb.storage.database();
    expect(db.pragma('user_version', { simple: true })).toBe(5);
    expect(host.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
    if (process.env.BB_THREAD_STORAGE) {
      const evidence = join(process.env.BB_THREAD_STORAGE, 'delegation-router-v1-implementation');
      mkdirSync(evidence, { recursive: true });
      writeFileSync(join(evidence, 'current-contract.json'), JSON.stringify({
        tool: { name: tool.name, inputSchema: tool.inputSchema },
        refusalEnvelope: result,
        userVersion: 5,
        schema: db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all(),
        sdkCalls: host.harness.inspection.sdk.calls,
        evidence: 'SDK fake host and temporary database; no live data',
      }, null, 2));
    }
  } finally {
    await host.harness.lifecycle.dispose();
  }
});

describe.skipIf(!available)('Phase A: installed BB causal-context boundary (not scope PASS)', () => {
  it('pins source evidence to the current audited BB/SDK baseline and declared SDK dependency', () => {
    expect(JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8')).version).toBe(auditBaseline.bbVersion);
    expect(JSON.parse(readFileSync(new URL('./node_modules/@get-bb/plugin-sdk/package.json', import.meta.url), 'utf8')).version).toBe(auditBaseline.pluginSdkVersion);
    expect(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).devDependencies['@get-bb/plugin-sdk']).toBe(auditBaseline.pluginSdkVersion);
  });

  it.each(['sequential', 'parallel'])('drops turn/call identity from %s calls of one request', async mode => {
    const f = routeFixture();
    if (mode === 'parallel') await Promise.all([f.invoke('turn-a', 'call-a'), f.invoke('turn-a', 'call-b')]);
    else { await f.invoke('turn-a', 'call-a'); await f.invoke('turn-a', 'call-b'); }
    expect(f.calls).toHaveLength(2);
    for (const { ctx } of f.calls) {
      expect(Object.keys(ctx).sort()).toEqual(['projectId', 'signal', 'threadId']);
      expect(ctx.turnId).toBeUndefined();
      expect(ctx.callId).toBeUndefined();
      expect(ctx.requestId).toBeUndefined();
    }
  });

  it('independent provider turns with identical input expose the same identity fields', async () => {
    const f = routeFixture();
    await f.invoke('turn-independent-a', 'call-a');
    await f.invoke('turn-independent-b', 'call-b');
    const visible = f.calls.map(({ input, ctx }) => ({ input, threadId: ctx.threadId, projectId: ctx.projectId }));
    expect(visible[0]).toEqual(visible[1]);
    expect(f.calls[0].ctx.signal).not.toBe(f.calls[1].ctx.signal);
    // Distinct AbortSignals identify neither an accepted input nor a retry chain.
  });

  it('retry request provenance exists in events but is absent from this tool context', () => {
    const events = source('/services/threads/thread-events.ts');
    expect(events).toContain('retryOfRequestId: args.retryOf.requestId');
    expect(events).toContain('retryAttempt: args.retryOf.attempt');
    expect(source('/services/threads/turn-retry.ts')).toContain('retryOf: { requestId: originalRequestId, attempt }');
  });

  it('RPC client category cannot attest that the caller is a human operator', () => {
    const registry = load(source('/services/plugins/plugin-rpc-caller.ts'), {
      'node:crypto': { createHash, randomBytes: () => { throw new Error('No credential issuance in audit'); } },
      '@bb/sdk': {},
    }).createPluginRpcCallerRegistry();
    expect(registry.resolve(undefined)).toEqual({ ok: true, caller: { kind: 'client' } });
    expect(registry.resolve('invalid-fixture-token')).toEqual({ ok: false });
  });

  it('new A2: native identity gives one immutable scope across requests of one Manager', async () => {
    const f = routeFixture();
    await f.invoke('turn-a', 'call-a');
    await f.invoke('turn-b', 'call-b');
    const first = captureManagerScope(f.calls[0].ctx);
    expect(first).toEqual(captureManagerScope(f.calls[1].ctx));
    f.calls[0].ctx.threadId = 'later-mutated-fixture';
    expect(first.managerId).toBe('manager-fixture');
    expect(Object.isFrozen(first)).toBe(true);
    expect(captureManagerScope(JSON.parse(JSON.stringify({ threadId: first.managerId, projectId: first.projectId })))).toEqual(first);
  });

  it('new A2: different authenticated Managers in one project are independent', async () => {
    const a = routeFixture('manager-a'), b = routeFixture('manager-b');
    await Promise.all([a.invoke('turn-a', 'call-a'), b.invoke('turn-b', 'call-b')]);
    expect(captureManagerScope(a.calls[0].ctx)).not.toEqual(captureManagerScope(b.calls[0].ctx));
    expect(() => captureManagerScope({ threadId: '', projectId: 'project-fixture' })).toThrow('manager_scope_unknown');
    expect(() => captureManagerScope({ threadId: 'manager-a', projectId: '' })).toThrow('manager_scope_unknown');
  });
});

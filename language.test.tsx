// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup} from '@testing-library/react';
import {readFileSync,readdirSync} from 'node:fs';
import ts from 'typescript';
import {renderSlot} from '@get-bb/plugin-sdk/testing/app';
import {catalogueFixture} from './catalogue-fixture.js';
import {useTranslate} from './language.js';
import {fallbackReason,fallbackReasons} from './fallback-text.js';

afterEach(cleanup);
const parse=(file:string)=>ts.createSourceFile(file,readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,file.endsWith('x')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
function visit(node:ts.Node,see:(node:ts.Node)=>void){see(node);ts.forEachChild(node,child=>visit(child,see));}
/** Plain texts an expression may show, through conditions. */
function texts(node:ts.Expression):string[]{
  if(ts.isStringLiteralLike(node))return [node.text];
  if(ts.isConditionalExpression(node))return [...texts(node.whenTrue),...texts(node.whenFalse)];
  if(ts.isParenthesizedExpression(node))return texts(node.expression);
  return [];
}
const isText=(text:string)=>/[A-Za-z]{3}/.test(text);

it('has a Russian text for everything the interface shows',()=>{
  const russian=new Set<string>();
  visit(parse('language.ts'),node=>{if(ts.isPropertyAssignment(node) && (ts.isStringLiteral(node.name) || ts.isIdentifier(node.name)))russian.add(node.name.text);});
  const untranslated:string[]=[],raw:string[]=[];
  for(const file of readdirSync('.').filter(name=>(name.endsWith('.tsx') || name==='stats-text.ts') && !name.includes('.test.')))visit(parse(file),node=>{
    if(ts.isCallExpression(node) && /^(tr|t|say)$/.test(node.expression.getText()) && node.arguments[0])
      untranslated.push(...texts(node.arguments[0]).filter(text=>isText(text) && !russian.has(text)).map(text=>file+': '+text));
    // app.tsx still holds the old Research editor, which the plugin no longer opens.
    if(file==='app.tsx')return;
    if(ts.isJsxText(node) && isText(node.text))raw.push(file+': '+node.text.trim());
    if(ts.isJsxAttribute(node) && /^(title|description|placeholder|aria-label)$/.test(node.name.getText()) && node.initializer){
      const value=ts.isJsxExpression(node.initializer)?node.initializer.expression:node.initializer;
      if(value)raw.push(...texts(value as ts.Expression).filter(isText).map(text=>file+': '+text));
    }
    if(ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent))raw.push(...texts(node.expression).filter(isText).map(text=>file+': '+text));
  });
  expect(untranslated).toEqual([]);expect(raw).toEqual(['project-profiles.tsx: Router']);
});
it('translates server error codes and keeps unknown details',()=>{
  const cases:[string,string][]=[
    ['revision_conflict: revision_conflict','Данные изменены в другом окне'],
    ['Error: invalid_profile: Import must be one JSON object.','Профиль не принят: Импорт должен содержать один объект JSON.'],
    ['invalid_profile: Project x is unavailable.','Профиль не принят: Project x is unavailable.'],
    ['unknown_code: text','unknown_code: text'],['My role','My role'],
  ];
  const Probe=()=>{const t=useTranslate();return <ul>{cases.map(([key])=><li key={key}>{t(key)}</li>)}</ul>;};
  const show=(language:string)=>[...renderSlot({component:Probe} as any,{},{settings:{language}}).container.querySelectorAll('li')].map(item=>item.textContent);
  expect(show('ru')).toEqual(cases.map(([,russian])=>russian));cleanup();
  expect(show('en')).toEqual(cases.map(([key])=>key));
});
it('defaults to English and accepts only the two languages',async()=>{
  const f=await catalogueFixture();
  try{
    await f.harness.behavior.callRpc('router.set',{language:'ru'});
    await expect(f.harness.behavior.callRpc('router.set',{language:'auto'})).rejects.toThrow();
    expect(f.harness.registrations.settingsDescriptors).toMatchObject({language:{default:'en',options:['en','ru']}});
  }finally{await f.harness.lifecycle.dispose();}
});
it('has a Russian text for every reason of a fallback model',()=>{
  const Probe=()=>{const t=useTranslate();return <ul>{fallbackReasons.map(reason=><li key={reason}>{fallbackReason({model:'M',reason},t)}</li>)}</ul>;};
  const items=[...renderSlot({component:Probe} as any,{},{settings:{language:'ru'}}).container.querySelectorAll('li')].map(item=>item.textContent!);
  expect(items).toHaveLength(7);for(const text of items){expect(text).toContain('M');expect(text).toMatch(/[а-я]/);}
});

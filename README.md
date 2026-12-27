# Delegation Router

**English** · [Русский](README.ru.md)

Give a task to a specialist without leaving your BB chat. Choose a model and an approval mode for each role, then review the result in the same conversation.

Start with one of **11 built-in profiles**, including Researcher, Code Reviewer and Tester, or create your own. The interface supports English and Russian. Some profiles contain Russian instructions. You can edit them to change the response language.

## Install

You need BB with a configured model provider and a project. Build verified with BB 0.52.0 and SDK 0.6.255.

```sh
bb plugin install git:https://github.com/devalextelematika/Delegation-Router.git@v1.0.0
```

## Set up one role

1. Open **Delegation Router → Profiles → Researcher**.
2. Click **Fill in the default model**. Keep it or pick another available model.
3. For a first run, set **Profile Worker approval** to **Native Allow once for each Worker**.
4. Open **Where it works** and connect your project. Turn on **Enable this profile** and click **Save profile**.
5. Under **Projects**, check that **Router** is on for that project. Save any changes. Turn on **Enable delegation** at the top of the page.

Agents work in the same project environment. Review the permissions before you approve a run. Instructions alone cannot prevent file changes.

## Try it

Try this request in a new top-level chat in the project.

> Ask Researcher via Delegation Router to compare the test instructions in the README with the build scripts and CI configuration. Report the test commands and any differences, with file references. Do not run tests or edit files.

Approve the request. The result returns to the original chat. Open **Runs** to inspect the agent’s chat or **Statistics** to compare runs and token usage.

**No agent available?** Check the message below the profile name, then check project access, chat restrictions in **Settings**, and model availability. You can also ask the agent to list available profiles using `delegate_agent` with `list`.

## Development

With Node.js 24 and the BB CLI, run `npm ci`, `npm run typecheck`, `bb plugin types --check`, `npm test` and `bb plugin build .`. Some host-specific tests require the matching BB Windows installation.

[Release notes and limitations](CHANGELOG.md) · [MIT license](LICENSE)

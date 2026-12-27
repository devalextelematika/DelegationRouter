# Delegation Router v1.0.0

## English

First stable release for BB. Delegate research, code reviews and tests from your main chat. The agent reports back in the same conversation.

- Start with 11 built-in profiles, create roles or import and export them as JSON.
- Choose a model per role, set project overrides and configure an optional fallback model.
- Control which projects and chats can delegate, request approval for each launch and limit concurrent runs per role and main chat.
- Follow work on the agent map, open individual runs and compare duration and token usage.
- Use the interface in English or Russian. Existing `delegate_research` calls remain supported.

**Known limits.** If BB misses a restart event and cannot list chats, a resumed agent may temporarily exceed the concurrency limit. Token totals can be incomplete for multi-turn runs.

[Install and configure](https://github.com/devalextelematika/Delegation-Router/blob/v1.0.0/README.md)

## RU

Первый стабильный выпуск для BB. Из основного чата можно поручить агенту поиск информации, проверку кода или запуск тестов. Результат вернётся в тот же чат.

- Выбирайте из 11 готовых профилей, создавайте свои и обменивайтесь ими в формате JSON.
- Назначайте модели для ролей и отдельных проектов. При необходимости укажите запасную модель.
- Настраивайте доступ для проектов и чатов, подтверждение каждого запуска и лимит исполнителей одной роли в каждом основном чате.
- Следите за работой на карте агентов, открывайте отдельные запуски и сравнивайте время работы и расход токенов.
- Переключайте интерфейс между русским и английским. Сохранена поддержка вызовов `delegate_research`.

**Известные ограничения.** Если BB пропустит событие о возобновлении работы и не сможет получить список чатов, число исполнителей может временно превысить лимит. При нескольких ходах в одном запуске статистика может учитывать не все токены.

[Установка и настройка](https://github.com/devalextelematika/Delegation-Router/blob/v1.0.0/README.ru.md)

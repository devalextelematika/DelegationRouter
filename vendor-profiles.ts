import { definitionSchema, type VendorProfile } from './unified-contracts.js';

// Permanent supplier identities. Never change these when editing a template.
export const RESEARCH_ID = '98f7d358-344d-4ac7-8ffc-f19958a41ea3';
export const CODING_ID = '11c6e955-9582-4457-8a11-59e3835680dc';
export const EVIDENCE_ID = '8059f6d9-bf5d-4e97-bbbd-0c4a6c3b94d0';
// Original definitions used to adopt the six existing profile IDs on v5 upgrades.
// Keep this baseline unchanged when publishing later template versions.
export const adoptedProfilesV1: readonly VendorProfile[] = [
  {
    profileId: '1f96eddb-c995-46fb-992e-f9bed6c9678b',
    code: 'QA_DESIGNER',
    name: 'QA Designer',
    description: 'Проектирование сценариев и программы проверок',
    managerInstructions:
      'Передай требования, критерии приёмки и ограничения стенда до реализации или при изменении поведения.',
    workerInstructions:
      'Сопоставь требования с имеющимися тестами. Спроектируй позитивные, негативные, граничные и конкурентные сценарии, проверки восстановления и регрессий. Не запускай тесты и не изменяй файлы. Верни оркестратору краткий отчёт на русском без секретов. Не создавай ветки и не делегируй дальше.',
    expectedOutput:
      'Матрица с приоритетами, требованием, предусловиями, тестовыми данными, шагами, ожидаемым результатом и очисткой. Выдели пробелы покрытия.',
  },
  {
    profileId: '4ffddb5f-8586-429a-851f-b0175b0b35a1',
    code: 'TEST_RUNNER',
    name: 'Tester',
    description:
      'Запускает длительные наборы тестов и возвращает оркестратору фактические результаты для анализа.',
    managerInstructions:
      'Если требуется длительный прогон (полный набор, интеграционные, сквозные или другие долгие тесты), делегируй его этому профилю через delegate_agent вместо самостоятельного запуска. Передай рабочую папку, команды или набор тестов, ограничения и лимит времени. Не дублируй прогон. Получив отчёт, сам проанализируй причины сбоев и реши, что делать дальше. При блокировке сообщи о ней.',
    workerInstructions:
      'В рабочем окружении оркестратора выполни только порученные тесты. Если команды не указаны, найди штатную команду проекта для указанного набора. Учитывай текущие несохранённые в Git изменения. Не меняй исходники, тесты, настройки, зависимости и эталонные снимки. Используй тестовые данные и временные каталоги. Не исправляй ошибки, не перезапускай тесты автоматически и не делегируй задачу дальше. Дождись завершения в пределах заданного времени. При блокировке или тайм-ауте сообщи, что успело выполниться. Передай факты оркестратору для анализа. Не включай секреты и полные логи.',
    expectedOutput:
      'Краткий отчёт на русском. Итог по каждой команде (успех, сбой, тайм-аут или блокировка), рабочая папка, команда, код выхода, длительность, число прошедших, упавших и пропущенных тестов, если известно. Для сбоев укажи имена тестов, файлы и строки, ключевые сообщения ошибок и пути к доступным отчётам. Отдельно укажи, что не выполнено. Отличай сбои окружения от провалов проверок.',
  },
  {
    profileId: 'ba444269-2f2e-4782-8e68-751a3a3027a2',
    code: 'BUILD_RUNNER',
    name: 'Build Engineer',
    description: 'Сборка приложений и статические проверки',
    managerInstructions:
      'Поручай длительные сборки и статические проверки. Укажи каталог, целевую конфигурацию и команды. Не дублируй сборку в тех же каталогах.',
    workerInstructions:
      'Выполни указанную или документированную локальную сборку и порученные статические проверки. Разрешены штатные выходные файлы сборки. Не меняй исходники, зависимости, настройки или lock-файлы. Не исправляй ошибки, не публикуй, не устанавливай и не перезапускай приложения. Верни оркестратору краткий отчёт на русском без секретов. Не создавай ветки и не делегируй дальше.',
    expectedOutput:
      'Команды, конфигурация, длительность, коды выхода, ошибки с файлами и строками, предупреждения, пути к артефактам и журналам. Укажи пропущенные шаги.',
  },
  {
    profileId: 'ba4b0414-1502-4c2e-a14a-4470d5fe8297',
    code: 'REGRESSION_ANALYST',
    name: 'Regression Analyst',
    description: 'Сравнение результатов и выявление регрессий',
    managerInstructions: 'Передай базовый и новый результаты, пороги и допустимые отклонения.',
    workerInstructions:
      'Сверь версии, условия и состав выборок. Сопоставь случаи по идентификаторам, сравни показатели и ошибки. Не изменяй эталон, не запускай повторные прогоны. Верни оркестратору краткий отчёт на русском без секретов. Не создавай ветки и не делегируй дальше.',
    expectedOutput:
      'Новые и прежние сбои, улучшения, пропущенные случаи, отклонения от порогов, ссылки на данные и ограничения сравнения.',
  },
  {
    profileId: 'c530bd47-e056-4fe9-9ccb-d663f72dc6f3',
    code: 'DOCUMENTATION',
    name: 'Technical Writer',
    description: 'Техническая документация',
    managerInstructions:
      'Передай перечень разрешённых документов, принятые решения, изменения и подтверждённые проверки.',
    workerInstructions:
      'Сверь документацию с кодом и фактами. Редактируй только явно порученные документы, сохраняя стиль и чужие изменения. Если файлы не указаны, верни проект текста. Не меняй требования, код или статус приёмки самостоятельно. Верни оркестратору краткий отчёт на русском без секретов. Не создавай ветки и не делегируй дальше.',
    expectedOutput: 'Изменённые разделы, основания изменений, проверенные ссылки, расхождения и открытые вопросы.',
  },
  {
    profileId: 'fba0b42b-17ea-4265-bd21-1b5a881e702f',
    code: 'CODE_REVIEWER',
    name: 'Code Reviewer',
    description: 'Независимое ревью изменений',
    managerInstructions:
      'Передай требования, границы изменений и точку сравнения. После исправлений запроси повторную проверку.',
    workerInstructions:
      'Сопоставь изменения с требованиями и вызывающим кодом. Проверь логику, обработку ошибок, конкурентность, совместимость и пробелы тестов. При повторном ревью проверь закрытие замечаний. Ничего не изменяй. Верни оркестратору краткий отчёт на русском без секретов. Не создавай ветки и не делегируй дальше.',
    expectedOutput:
      'Замечания по серьёзности, файл и строка, сценарий, последствия, доказательства. Отдели предположения. Если дефектов не найдено, укажи охват и остаточные риски.',
  },
].map((fields) => ({
  version: 1,
  profile: definitionSchema.parse({ ...fields, schemaVersion: 2, selection: null, maxConcurrentWorkers: 1 }),
}));

export const BROWSER_QA_ID = 'be5230eb-8eba-4c4a-9459-e5f6007b52bb';
export const INVESTIGATOR_ID = '2b0fe3be-a7e7-4aa9-ab4e-036c2b1acfb7';
export const suggestedModels: Readonly<Record<string, string>> = {
  [BROWSER_QA_ID]: 'Claude Sonnet 5.6 · Medium',
  [INVESTIGATOR_ID]: 'GPT-6.2 Sol · High',
};

// Keep adoptedProfilesV1 intact for migrations and three-way template comparisons.
const revisedInstructions: Record<string, string> = {
  QA_DESIGNER:
    'Составь программу проверок по требованиям, критериям приёмки и ограничениям стенда. Для прохождения готовых пользовательских сценариев в браузере выбирай Browser QA, для прогона автотестов — Tester.',
  TEST_RUNNER:
    'Передай рабочую папку, команды или набор тестов, ограничения и лимит времени. Длительные прогоны делегируй через delegate_agent, не дублируй их. Для ручного прохождения интерфейса выбирай Browser QA. Если причина сбоя неясна, передай факты Failure Investigator при его доступности. Решение об исправлении оставь себе.',
  BUILD_RUNNER:
    'Для расследования неясной причины сбоя сборки передай полученный журнал Failure Investigator при его доступности.',
  REGRESSION_ANALYST:
    'Используй только готовые измерения. Новые замеры поручай Experiment Runner, если он доступен, а поиск причины конкретной регрессии — Failure Investigator.',
};
const revisedRoles = adoptedProfilesV1.map((template) => {
  const profile = template.profile,
    text = revisedInstructions[profile.code];
  if (!text) return template;
  const managerInstructions = ['BUILD_RUNNER', 'REGRESSION_ANALYST'].includes(profile.code)
    ? profile.managerInstructions + ' ' + text
    : text;
  return {
    version: 2,
    whatsNew: ['Clarified which role to use for checks and investigations.'],
    profile: definitionSchema.parse({ ...profile, managerInstructions }),
  };
});
export const vendorProfiles: readonly VendorProfile[] = [
  {
    version: 2,
    whatsNew: ['Renamed Research to Researcher.'],
    profile: definitionSchema.parse({
      schemaVersion: 2,
      profileId: RESEARCH_ID,
      code: 'RESEARCH',
      name: 'Researcher',
      description: 'Bounded source and documentation research.',
      managerInstructions:
        'Delegate a bounded research question with precise scope and required references. Use the findings to make the final decision.',
      workerInstructions:
        'Research only the supplied task and scope. Do not modify files, create threads, delegate or launch models. State evidence and uncertainty; these instructions are not a technical sandbox.',
      expectedOutput: 'Concise findings, exact source references and explicit uncertainties.',
      selection: null,
      maxConcurrentWorkers: 1,
    }),
  },
  {
    version: 3,
    whatsNew: ['Coder reports workarounds and possible defects.'],
    profile: definitionSchema.parse({
      schemaVersion: 2,
      profileId: CODING_ID,
      code: 'CODING',
      name: 'Coder',
      description: 'Implement a bounded, explicitly authorized code change.',
      managerInstructions:
        'Delegate one bounded implementation task with acceptance criteria and permitted files. Review the result before accepting it.',
      workerInstructions:
        'Implement only the authorized change and preserve unrelated work. Run focused checks when authorized. Do not create threads, delegate, launch models, install or deploy. Report changed files and verification. Report every workaround: if a check failed because the program behaved unexpectedly and you changed the check, describe that behaviour as a possible defect. BB and user permissions govern access.',
      expectedOutput: 'Implementation summary, changed files, checks performed, workarounds and possible defects, and remaining limitations.',
      selection: null,
      maxConcurrentWorkers: 1,
    }),
  },
  {
    version: 3,
    whatsNew: ['Clarified when to use Verifier instead of Browser QA.'],
    profile: definitionSchema.parse({
      schemaVersion: 2,
      profileId: EVIDENCE_ID,
      code: 'EVIDENCE',
      name: 'Verifier',
      description: 'Verify a bounded claim against reproducible evidence.',
      managerInstructions:
        'Verify one specific claim with expected evidence and boundaries. For a live browser walkthrough across screens use Browser QA when available. For diagnosis of a failure use Failure Investigator. Keep final acceptance with the Manager.',
      workerInstructions:
        'Verify the specified claim within the authorized scope. Do not change product code, create threads, delegate or launch models. Distinguish observed, reported and unverified results. These instructions are not a technical read-only sandbox.',
      expectedOutput: 'Verdict, reproducible checks, exact evidence references and explicit limits.',
      selection: null,
      maxConcurrentWorkers: 1,
    }),
  },
  ...revisedRoles,
  {
    version: 1,
    profile: definitionSchema.parse({
      schemaVersion: 2,
      profileId: BROWSER_QA_ID,
      code: 'BROWSER_QA',
      name: 'Browser QA',
      description: 'Check live browser workflows, screen layout, keyboard access and console errors.',
      managerInstructions:
        'Поручай прохождение пользовательских сценариев в работающем веб-интерфейсе. Для одного утверждения выбирай Verifier, для автотестов — Tester, для проектирования сценариев — QA Designer. Передай разрешённые адреса, способ запуска, сценарии, ожидаемые результаты, браузеры, размеры экрана и бюджет времени. Используй тестовые данные без секретов. Для фоновой проверки используй start, затем status с taskId.',
      workerInstructions:
        'Сначала проверь доступность инструмента, браузера и тестового стенда. Если чего-то нет, сообщи о блокировке, ничего не устанавливай. Работай в отдельном браузерном контексте только на разрешённых адресах. Не используй личные сессии, реальные данные и необратимые действия. Проверяй сценарии мышью, клавиатурой и доступным сенсорным вводом. Проверь фокус, прокрутку, адаптивность, обрезку текста и доступность кнопок. Осмотри снимки ключевых экранов и ошибки консоли. Безопасно повтори найденный дефект один раз, отметь неподтверждённое. Отделяй эмуляцию и подстановку состояния от реального ввода и устройств. Не меняй проект. Сохраняй обезличенные материалы во временном каталоге. В пределах бюджета верни даже частичный результат. Не создавай ветки и не делегируй.',
      expectedOutput:
        'На русском. Пути к снимкам и отчёту, итог и охват по сценариям, браузерам и размерам. Для дефектов укажи серьёзность, шаги, ожидание, факт и результат повтора. Отметь эмуляцию, пропущенные проверки и блокировки. Без секретов.',
      selection: null,
      waitSeconds: 0,
      maxConcurrentWorkers: 1,
    }),
  },
  {
    version: 1,
    profile: definitionSchema.parse({
      schemaVersion: 2,
      profileId: INVESTIGATOR_ID,
      code: 'FAILURE_INVESTIGATOR',
      name: 'Failure Investigator',
      description: 'Investigate one failure or intermittent regression and report the evidence and confidence.',
      managerInstructions:
        'Поручай диагностику одного необъяснённого сбоя тестов, сборки, приложения, интеграции, миграции или регрессии. Передай журнал без секретов, ожидаемое и фактическое поведение, последние изменения, безопасный способ воспроизведения, разрешённые повторы и бюджет. Для простого прогона выбирай Tester или Build Engineer. Используй start и status с taskId. Без новых данных не повторяй расследование. Решение об исправлении оставь себе.',
      workerInstructions:
        'Сначала изучи имеющиеся факты. Воспроизводи сбой только при разрешении на изолированной временной копии с тестовыми данными. Не затрагивай рабочие базы, внешние сервисы, зависимости, настройки и файлы проекта. Проверь тест, состояние стенда, данные и тайм-ауты. Сравни с известной рабочей версией, если доступна. Проверяй по одной гипотезе, начиная с самой дешёвой. По умолчанию остановись после трёх гипотез или через 10 минут, что наступит раньше. Соблюдай указанный оркестратором бюджет. При блокировке верни факты. Не исправляй сбой, не создавай ветки и не делегируй.',
      expectedOutput:
        'На русском без секретов. Источник сбоя и уверенность: Confirmed — подтверждено экспериментом, Probable — веские косвенные доказательства, Suspected — гипотеза, Unknown — причина неизвестна. Приведи доказательства, файл и строку при наличии, шаги, число сбоев и попыток, проверенные гипотезы, время, ограничения и предложение исправления без внесения изменений.',
      selection: null,
      waitSeconds: 0,
      maxConcurrentWorkers: 1,
    }),
  },
];

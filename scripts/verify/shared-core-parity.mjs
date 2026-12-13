import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, stat, readdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';

// Match only the user turn, after the optional timestamp added by chat-time-context.
function fixtureUserText(message) {
  if (message?.role !== 'user' || typeof message.content !== 'string') return '';
  return message.content.replace(/^<internal_context>用户发送这条消息的时间：[^\r\n]*?<\/internal_context>\r?\n\r?\n/u, '');
}

const require = createRequire(import.meta.url);
const { createWebServer } = require('../../dist/server/server/index.js');
const data = await mkdtemp(path.join(os.tmpdir(), 'cyrene-core-parity-'));
const workspace = path.join(data, 'workspace'); await mkdir(workspace);
const backgroundScript = path.join(workspace, 'parity-background.cjs');
const backgroundPidFile = path.join(workspace, 'parity-background.pid');
const quotedBackgroundCommand = [process.execPath, backgroundScript, backgroundPidFile].map(value => `"${value}"`).join(' ');
// cmd /s /c strips the outer quotes; retain the quoted executable path inside.
const backgroundCommand = process.platform === 'win32' ? `"${quotedBackgroundCommand}"` : quotedBackgroundCommand;
await writeFile(backgroundScript, "require('node:fs').writeFileSync(process.argv[2], String(process.pid)); console.log('parity-background-ready'); setInterval(() => {}, 1000);\n");
let backgroundJobId, backgroundPid;
let backgroundStopped = false;
function shellRecord(jobId) {
  const database = new DatabaseSync(path.join(data, 'cyrene.sqlite'), { readOnly: true });
  try {
    const row = jobId
      ? database.prepare('SELECT record_json FROM shell_jobs WHERE job_id=?').get(jobId)
      : database.prepare('SELECT record_json FROM shell_jobs WHERE json_extract(record_json,\'$.command\')=?').get(backgroundCommand);
    return row ? JSON.parse(row.record_json) : null;
  } finally { database.close(); }
}
const requests = [], results = [], events = [], logs = [];
const historyOnly = process.argv.includes('--history');
const historyChecks = new Set([
  'Unauthenticated API is blocked',
  'An explicitly referenced old conversation supplies only its visible text for the claimed Web turn',
  'Ordinary Chat can search and read past conversations through the model tools',
  'Logout revokes the established WebSocket',
]);
function readToolResult(messages, toolName) {
  const call = messages.flatMap(message => message.tool_calls ?? []).find(call => call.function?.name === toolName);
  const message = messages.find(message => message.role === 'tool' && message.tool_call_id === call?.id);
  if (!message) return null;
  const value = JSON.parse(message.content);
  const payload = value.output ?? value.message;
  if (typeof payload === 'string') { try { return JSON.parse(payload); } catch { return payload; } }
  return value;
}
const fixtureModel = createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw || '{}'); requests.push(body);
  const tools = body.tools?.map(tool => tool.function?.name || tool.name) ?? [];
  const caseIndex = body.messages?.findLastIndex(message => fixtureUserText(message).startsWith('case:')) ?? -1;
  const userText = JSON.stringify(body.messages?.[caseIndex]?.content || '');
  const roundMessages = body.messages?.slice(caseIndex + 1) ?? [];
  const toolMessages = roundMessages.filter(message => message.role === 'tool');
  const toolCalls = roundMessages.flatMap(message => message.tool_calls ?? []);
  const called = name => toolCalls.some(call => call.function?.name === name);
  let name, args;
  if (tools.length && /case:write-(work|code)/.test(userText) && !toolMessages.length) {
    name = tools.includes('Write') ? 'Write' : 'write_file';
    const mode = userText.includes('case:write-code') ? 'code' : 'work';
    args = { ...(name === 'Write' ? { file_path: path.join(workspace, `proof-${mode}.txt`) } : { path: path.join(workspace, `proof-${mode}.txt`) }), content: `shared-core-${mode}` };
  } else if (userText.includes('case:plugin') && !called('parity-plugin_echo')) { name = 'parity-plugin_echo'; args = { value: 'plugin-executed' }; }
  else if (tools.includes('channel_send_file') && userText.includes('case:channel-file') && !toolMessages.length) { name = 'channel_send_file'; args = { channel: 'wechat', filePath: path.join(workspace, 'proof-work.txt') }; }
  else if (tools.includes('run_shell') && userText.includes('case:shell-background') && !toolMessages.length) {
    name = 'run_shell'; args = { command: backgroundCommand, cwd: workspace, shell: process.platform === 'win32' ? 'cmd' : 'bash', run_in_background: true };
  }
  const toolResult = toolName => readToolResult(roundMessages, toolName);
  let historyAnswer;
  if (userText.includes('case:history-agent')) {
    const search = toolResult('search_chat_history');
    const history = toolResult('read_chat_history');
    if (!called('search_chat_history')) {
      name = 'search_chat_history'; args = { query: 'legacy question', limit: 5 };
    } else if (search?.items?.[0] && !called('read_chat_history')) {
      const source = search.items[0];
      name = 'read_chat_history'; args = { conversationId: source.conversationId, ...(source.sourceRef ? { sourceRef: source.sourceRef } : {}), limit: 4 };
    } else if (history?.messages) {
      const reply = history.messages.find(message => message.role === 'assistant');
      if (typeof reply?.text === 'string') historyAnswer = `旧对话中的原回答是：${reply.text}`;
    }
  }
  if (userText.includes('case:exam')) {
    const plan = toolResult('learn_exam_create_plan'), added = toolResult('learn_exam_add_single_choice'), published = toolResult('learn_exam_publish');
    if (!plan) { name = 'learn_exam_create_plan'; args = { schemaVersion: 1, title: 'Parity arithmetic', subject: 'Math', durationMinutes: 15, totalPoints: 10, quotas: [{ type: 'single_choice', count: 1, points: 10, learningObjectives: ['arithmetic'] }] }; }
    else if (!added) { name = 'learn_exam_add_single_choice'; args = { draftId: plan.draftId, questions: [{ type: 'single_choice', prompt: '1+1=?', points: 10, learningObjective: 'arithmetic', explanation: 'Two units', options: ['2', '3'], correctIndex: 0 }] }; }
    else if (!published) { name = 'learn_exam_publish'; args = { draftId: plan.draftId }; }
  }
  if (userText.includes('case:grade')) {
    const examId = String(body.messages[caseIndex].content).split(' ').at(-1), submission = toolResult('learn_exam_get_submission');
    if (!submission) { name = 'learn_exam_get_submission'; args = { examId }; }
    else if (!toolResult('learn_exam_save_grading')) { name = 'learn_exam_save_grading'; args = { examId, result: { totalScore: 10, summary: 'Passed', questionResults: submission.questions.map(question => ({ questionId: question.id, awardedPoints: question.points, feedback: 'Correct' })), abilityAnalysis: [{ ability: 'arithmetic', score: 10, total: 10, feedback: 'Passed' }], nextSteps: ['Practice'] } }; }
  }
  if (tools.includes('task') && userText.includes('case:subagent') && !toolMessages.length) {
    const schema = body.tools.find(tool => tool.function?.name === 'task').function.parameters;
    name = 'task'; args = { description: 'Inspect parity fixture', prompt: 'case:child Inspect workspace and report.', subagent_type: 'general', access_mode: 'read_only', max_parallel_tool_calls: 2, companion_id: schema.properties.companion_id.enum[0] };
  }
  if (tools.includes('invoke_skill') && userText.includes('case:skill') && !toolMessages.length) { name = 'invoke_skill'; args = { skill_id: 'parity-skill' }; }
  if (userText.includes('case:browser')) {
    if (!toolResult('browser_control_start')) { name = 'browser_control_start'; args = {}; }
    else if (!toolResult('browser_get_page_elements')) { name = 'browser_get_page_elements'; args = {}; }
    else if (!toolResult('browser_get_element_css') || !toolResult('browser_click')) {
      const text = toolResult('browser_get_page_elements').message ?? toolResult('browser_get_page_elements');
      const observationId = /observationId=([\w-]+)/.exec(text)?.[1], ref = /button "Click fixture" \[ref=([^\]]+)\]/.exec(text)?.[1];
      name = !toolResult('browser_get_element_css') ? 'browser_get_element_css' : 'browser_click'; args = { observationId, ref };
    } else if (!called('browser_screenshot')) { name = 'browser_screenshot'; args = { question: 'Read the visible local fixture page' }; }
    else if (!toolResult('browser_control_stop')) { name = 'browser_control_stop'; args = {}; }
  }
  if (userText.includes('case:picker-css') && !toolResult('browser_get_element_css')) {
    name = 'browser_get_element_css'; args = { observationId: /obs=([\w-]+)/.exec(userText)?.[1], ref: /ref=([\w-]+)/.exec(userText)?.[1] };
  }
  // 声明可能按需加载。模型先检索缺失规格，等下一次请求实际包含该工具才调用。
  const wanted = name ?? (userText.includes('case:learn') ? 'learn_exam_create_plan' : undefined);
  if (wanted && !tools.includes(wanted)) {
    const query = `select:${wanted}`;
    const searched = toolCalls.some(call => call.function?.name === 'tool_search' && JSON.parse(call.function.arguments).query === query);
    name = tools.includes('tool_search') && !searched ? 'tool_search' : undefined;
    args = { query };
  }
  const content = JSON.stringify(body.messages ?? []).includes('sessionSummary') && JSON.stringify(body.messages ?? []).includes('workspaceSummary')
    ? JSON.stringify({ sessionSummary: '本地验收已完成，后续任务以最新用户指令为准。', workspaceSummary: '这是隔离验收工作区。' })
    : historyAnswer ?? '昔涟在这里，验收完成。';
  if (!body.stream) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: 'fixture', object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 12, total_tokens: 112 } })); return; }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (delta, finish_reason = null, usage) => res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}) })}\n\n`);
  chunk({ role: 'assistant' });
  if (name) { chunk({ tool_calls: [{ index: 0, id: `call-${randomUUID()}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }); chunk({}, 'tool_calls'); }
  else { chunk({ content }); chunk({}, 'stop'); }
  res.write(`data: ${JSON.stringify({ id: 'fixture', model: body.model, choices: [], usage: { prompt_tokens: 100, completion_tokens: 12, total_tokens: 112 } })}\n\ndata: [DONE]\n\n`); res.end();
});
await new Promise(resolve => fixtureModel.listen(0, '127.0.0.1', resolve));
const modelUrl = `http://127.0.0.1:${fixtureModel.address().port}/v1`;
await mkdir(path.join(data, 'prompts'));
await writeFile(path.join(data, 'prompts', 'chat_identity.md'), await readFile('prompts/chat_identity.md', 'utf8') + '\nPARITY_USER_PROMPT_OVERRIDE');
await writeFile(path.join(data, 'web-data.json'), JSON.stringify({ version: 1, sessions: [], recentProjects: [workspace], settings: { general: { uiTheme: 'charcoal-pink', uiThemeRadius: false, taskCharacterPersonaEnabled: true, chatToolsEnabled: false, maxParallelToolCalls: 4, momentsEnabled: true, cyreneMomentsPostingEnabled: false, cyreneMomentsReactionsEnabled: false, momentsCharacterReactionsEnabled: false, proactiveChatMode: 'off', plugins: { 'parity-plugin': true } }, config: { memoryMode: 'summary', runtimeSync: 'off' }, modelProfiles: [{ id: 'fixture-profile', provider: 'ChatGPT（OpenAI）', displayName: 'Fixture', apiKey: 'fixture-local-only', baseUrl: modelUrl, explicitTransport: 'openai', model: 'fixture-model', models: ['fixture-model'], multimodal: true }], defaultModelProfileId: 'fixture-profile' } }));
// Keep this short persistence check away from the evening recap scheduler on every runner.
const utcHour = new Date().getUTCHours();
const fixtureTimezone = utcHour < 7 ? 'Asia/Shanghai' : utcHour < 17 ? 'UTC' : 'Pacific/Honolulu';
await writeFile(path.join(data, 'web-features.json'), JSON.stringify({ profile: { nickname: 'Fixture', timezone: fixtureTimezone }, channels: { wechat: { enabled: false }, feishu: { enabled: false }, qq: { enabled: false }, qqbot: { enabled: false } }, memory: { l0: { preferredName: '验收用户' }, l1: {}, l2: [], reflections: [] }, schedules: [], knowledge: { enabled: true, collections: [] }, moments: { posts: [], comments: [], reactions: [] }, enabledPlugins: { 'parity-plugin': true } }));
const pluginDir = path.join(data, 'plugins', 'parity-plugin'); await mkdir(pluginDir, { recursive: true });
await writeFile(path.join(pluginDir, 'manifest.json'), JSON.stringify({ apiVersion: 1, id: 'parity-plugin', name: 'Parity fixture', version: '1.0.0', description: 'Isolated parity fixture', author: 'Fixture', entry: 'index.cjs', defaultEnabled: true, settingsPanel: 'panel.html' }));
await writeFile(path.join(pluginDir, 'index.cjs'), `module.exports={register(ctx){require('node:fs').writeFileSync(${JSON.stringify(path.join(data, 'plugin-activated.txt'))},'activated');ctx.registerTool({id:'parity-plugin_echo',name:'Parity echo',description:'Echo fixture value',enabled:true,risk:'safe',modes:['work'],effectKind:'read',inputSchema:{type:'object',properties:{value:{type:'string'}},required:['value']},execute:async args=>'plugin:'+args.value});},unregister(){}};`);
await writeFile(path.join(pluginDir, 'panel.html'), '<!doctype html><p>Plugin fixture panel</p><script src="/.cyrene/panel-bridge.js"></script>');
const skillDir = path.join(data, 'skills', 'parity-skill'); await mkdir(skillDir, { recursive: true });
await writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: Parity fixture\ndescription: A fixture for instruction loading\neffectKind: read\nmodes: [work, code, learn]\n---\nPARITY_SKILL_INSTRUCTIONS: inspect the fixture, then report the result.');
// Old Windows/headless installations must survive the first SQLite startup.
const legacyConversation = { schemaVersion: 1, id: 'legacy-storage-fixture', title: 'Legacy storage fixture', mode: 'chat', createdAt: 1, updatedAt: 2,
  messages: [{ id: 'legacy-user', role: 'user', content: 'legacy question', modelContext: 'HIDDEN_REFERENCE_CONTEXT_MARKER', at: 1 },
    { id: 'legacy-assistant', role: 'model', content: 'legacy reply', reasoning: 'HIDDEN_REFERENCE_REASONING_MARKER', at: 2 }] };
const legacyTask = { schemaVersion: 1, id: 'legacy-task-fixture', parentConversationId: legacyConversation.id, parentRunId: 'legacy-parent-run', childRunId: 'legacy-child-run',
  description: 'Legacy task', subagentType: 'general', contextOpen: true, mode: 'work', status: 'completed', messages: [{ role: 'user', content: 'legacy task prompt' }], trace: [], todoItems: [], resultText: 'legacy task result', createdAt: 1, updatedAt: 2, completedAt: 2 };
const legacyFiles = [
  ['cyrene-chats/sessions/legacy-storage-fixture.json', legacyConversation],
  ['cyrene-tasks/sessions/legacy-task-fixture.json', legacyTask],
  ['token-usage.json', { version: 2, days: { '2026-10-08': { input: 71, output: 13, hit: 0, miss: 0, cacheCreation: 0, requests: 2, attemptedRequests: 2, models: { 'legacy-model': { input: 71, output: 13, hit: 0, miss: 0, cacheCreation: 0, requests: 2, attemptedRequests: 2 } } } } }],
];
for (const [file, content] of legacyFiles) { await mkdir(path.dirname(path.join(data, file)), { recursive: true }); await writeFile(path.join(data, file), JSON.stringify(content)); }
const options = { dataDir: data, secureCookies: false, setupToken: 'fixture-setup', sharedCore: true, logger: { info: value => logs.push(value), warn: value => logs.push(value), error: value => logs.push(value) } };
let handle = createWebServer(options);
await new Promise(resolve => handle.server.listen(0, '127.0.0.1', resolve));
let base = `http://127.0.0.1:${handle.server.address().port}`;
let cookie = '', clientToken = '', socket;
async function http(route, method = 'GET', body, headers = {}) {
  const response = await fetch(base + route, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await response.text(); let value; try { value = JSON.parse(text); } catch { value = text; } return { response, value };
}
async function invoke(channel, ...args) { const { response, value } = await http('/api/core/invoke', 'POST', { channel, args }, { 'X-Cyrene-Client': clientToken }); if (!response.ok) throw new Error(`${channel}: ${JSON.stringify(value)}`); return value; }
async function send(channel, ...args) { const result = await http('/api/core/send', 'POST', { channel, args }, { 'X-Cyrene-Client': clientToken }); assert.equal(result.response.status, 200); }
async function check(name, action) {
  if (historyOnly && !historyChecks.has(name)) return;
  const started = Date.now();
  await action();
  results.push({ name, ok: true, ms: Date.now() - started });
  console.log('PASS', name);
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function cssOutput(runId) {
  const root = path.join(data, 'cyrene-runs', 'tool-results');
  for (const file of await readdir(root, { recursive: true })) {
    if (!file.endsWith('meta.json')) continue;
    const meta = JSON.parse(await readFile(path.join(root, file), 'utf8'));
    if (meta.runId === runId && meta.toolName === 'browser_get_element_css') return readFile(path.join(root, path.dirname(file), 'output.txt'), 'utf8');
  }
  throw new Error('CSS output artifact missing');
}
async function waitFor(predicate, label, timeout = 15000) { const deadline = Date.now() + timeout; while (!predicate()) { if (Date.now() > deadline) throw new Error(`Timed out: ${label}`); await delay(30); } }
async function run(session, text, { turnId = `user-${randomUUID()}`, conversationReferenceId } = {}) {
  const prior = events.length;
  const ack = await invoke('agui:run', { sessionId: session.id, currentUser: { turnId, text, visibleContent: text }, assistantTurnId: `assistant-${randomUUID()}`, styleId: 'default', ...(conversationReferenceId ? { conversationReferenceId } : {}) });
  assert.equal(ack.success, true, JSON.stringify(ack));
  await waitFor(() => events.slice(prior).some(event => event.channel === 'agui:event' && ['RUN_FINISHED', 'RUN_ERROR'].includes(event.args[0]?.type) && event.args[0]?.runId === ack.runId), 'agent terminal', 45000);
  const stream = events.slice(prior).filter(event => event.channel === 'agui:event' && event.args[0]?.runId === ack.runId).map(event => event.args[0]);
  const error = stream.find(event => event.type === 'RUN_ERROR'); assert.equal(error, undefined, JSON.stringify(error));
  const finished = stream.find(event => event.type === 'RUN_FINISHED');
  assert.equal(finished?.result?.status, 'success', JSON.stringify(finished));
  await send('agui:run-persisted', { runId: ack.runId, sessionId: session.id });
  return { ack, stream };
}
try {
  await check('Unauthenticated API is blocked', async () => assert.equal((await http('/api/core/capabilities', 'POST', {})).response.status, 401));
  await http('/api/auth/bootstrap', 'POST', { username: 'admin', password: '123456' }, { 'X-Cyrene-Setup-Token': 'fixture-setup' });
  const login = await http('/api/auth/login', 'POST', { username: 'admin', password: '123456' }); assert.equal(login.response.status, 200); cookie = login.response.headers.get('set-cookie').split(';')[0];
  socket = new WebSocket(base.replace('http:', 'ws:') + '/ws', { headers: { Cookie: cookie } });
  socket.on('message', raw => { const event = JSON.parse(String(raw)); if (event.type === 'ready') clientToken = event.clientToken; if (event.type === 'CORE_EVENT') events.push(event); });
  await waitFor(() => clientToken, 'websocket handshake'); await handle.startChannels();
  const capabilityResponse = await http('/api/core/capabilities', 'POST', {}, { 'X-Cyrene-Client': clientToken });
  assert.equal(capabilityResponse.response.status, 200);
  const runtimeCapabilities = capabilityResponse.value;
  await check('Proactive settings round-trip and expose actual WeChat delivery readiness', async () => {
    const original = await invoke('settings:get-general');
    try {
      await invoke('settings:save-general', { proactiveChatMode: 'on', proactiveDeliveryTarget: 'wechat', proactiveTargetScore: 57 });
      const saved = await invoke('settings:get-general');
      assert.equal(saved.proactiveChatMode, 'on'); assert.equal(saved.proactiveDeliveryTarget, 'wechat'); assert.equal(saved.proactiveTargetScore, 57);
      const status = await invoke('settings:get-proactive-status');
      assert.equal(status.targetScore, 57); assert.deepEqual(status.delivery, { target: 'wechat', ready: false, reason: 'channel_offline' });
      assert.equal(typeof status.unansweredCount, 'number');
    } finally { await invoke('settings:save-general', original); }
  });
  await check('Upstream version and issue mail protocol reach the authenticated Web core', async () => {
    assert.equal(runtimeCapabilities.version, JSON.parse(await readFile('package.json', 'utf8')).version);
    const url = 'mailto:test@example.invalid?subject=fixture';
    assert.equal((await invoke('shell:open-external', url)).ok, true);
    await waitFor(() => events.some(event => event.channel === 'host:open-url' && event.args?.[0] === url), 'mail host event');
    assert.equal((await invoke('shell:open-external', 'javascript:alert(1)')).ok, false);
  });
  await check('Legacy model/profile/memory migration retains values', async () => { const settings = await invoke('settings:get-config'); assert.equal(settings.defaultModelProfileId, 'fixture-profile'); const panel = await invoke('memory-panel:get-data'); assert.equal(panel.l0.preferredName, '验收用户'); assert.equal(await readFile(path.join(data, 'plugin-activated.txt'), 'utf8'), 'activated'); });
  await check('SQLite imports legacy conversations, task sessions and usage without modifying source files', async () => {
    const session = await invoke('chats:get', legacyConversation.id); assert.deepEqual(session.messages.map(message => message.content), ['legacy question', 'legacy reply']);
    const task = await invoke('task-session:get', { taskId: legacyTask.id, parentConversationId: legacyConversation.id }); assert.equal(task.resultText, legacyTask.resultText);
    const database = new DatabaseSync(path.join(data, 'cyrene.sqlite'), { readOnly: true });
    try { assert.equal(database.prepare('SELECT input FROM token_usage WHERE model=?').get('legacy-model').input, 71); }
    finally { database.close(); }
    for (const [file, content] of legacyFiles) assert.deepEqual(JSON.parse(await readFile(path.join(data, file), 'utf8')), content);
  });
  await check('Theme and radius use persisted desktop settings', async () => { assert.equal(await invoke('ui-theme:get'), 'charcoal-pink'); assert.equal(await invoke('ui-theme-radius:get'), false); });
  await invoke('permission:set-level', 'full');
  const sessions = {};
  for (const mode of ['chat', 'work', 'code', 'learn']) {
    sessions[mode] = await invoke('chats:create', { title: `Parity ${mode}`, mode });
    if (mode !== 'chat') assert.equal((await invoke('chats:set-workspace', { sessionId: sessions[mode].id, workspaceRoot: workspace })).ok, true);
  }
  await check('Chat uses persona, respects user prompt overrides and excludes Work/Code tools by default', async () => { const start = requests.length; const result = await run(sessions.chat, 'case:chat 你是谁？'); assert.equal(result.stream.filter(event => event.type === 'TEXT_MESSAGE_CONTENT').length, 1); const body = requests.slice(start).find(request => request.stream); assert.ok(JSON.stringify(body.messages).includes('昔涟')); assert.ok(JSON.stringify(body.messages).includes('PARITY_USER_PROMPT_OVERRIDE')); assert.ok(!body.tools?.some(tool => ['Write', 'run_shell', 'lsp'].includes(tool.function?.name))); });
  let replayInput, replayRunId;
  await check('Chat without tools and duplicate dispatch use one durable execution', async () => {
    const general = await invoke('settings:get-general');
    const overrides = Object.fromEntries((await invoke('tool:get-catalog')).map(tool => [tool.id, { ...general.toolModeOverrides?.[tool.id], chat: false }]));
    await invoke('settings:save-general', { ...general, chatToolsEnabled: false, toolModeOverrides: overrides });
    try {
      replayInput = { sessionId: sessions.chat.id, currentUser: { turnId: 'sqlite-idempotency-user', text: 'case:chat-once', visibleContent: 'case:chat-once' }, assistantTurnId: 'sqlite-idempotency-assistant' };
      const prior = events.length, start = requests.length;
      const ack = await invoke('agui:run', replayInput); assert.equal(ack.success, true); replayRunId = ack.runId;
      await waitFor(() => events.slice(prior).some(event => event.channel === 'agui:event' && event.args[0]?.runId === ack.runId && ['RUN_FINISHED','RUN_ERROR'].includes(event.args[0]?.type)), 'plain chat terminal');
      assert.ok(events.slice(prior).some(event => event.args[0]?.runId === ack.runId && event.args[0]?.type === 'RUN_FINISHED'));
      await send('agui:run-persisted', { runId: ack.runId, sessionId: sessions.chat.id });
      assert.ok(requests.slice(start).filter(request => request.stream).every(request => !request.tools?.length));
      const count = requests.length, duplicate = await invoke('agui:run', replayInput);
      assert.equal(duplicate.duplicate, true); assert.equal(duplicate.runId, ack.runId); assert.equal(requests.length, count);
    } finally { await invoke('settings:save-general', general); }
  });
  await check('Plan transitions persist and broadcast conversation-scoped state', async () => {
    const conversationId = sessions.code.id, prior = events.length;
    assert.equal((await invoke('plan:set-mode', { conversationId, target: 'on', workspaceRoot: workspace })).state, 'PLAN_DISCUSSING');
    await waitFor(() => events.slice(prior).some(event => event.channel === 'plan:state-changed' && event.args[0]?.conversationId === conversationId && event.args[0]?.state === 'PLAN_DISCUSSING'), 'plan state broadcast');
    assert.equal((await invoke('plan:get-state', { conversationId })).state, 'PLAN_DISCUSSING');
    assert.equal((await invoke('plan:set-mode', { conversationId, target: 'off' })).state, 'NORMAL');
  });
  await check('Open folder uses authenticated server directory browsing', async () => {
    const prior = events.length; await invoke('chats:open-folder');
    await waitFor(() => events.slice(prior).some(event => event.channel === 'host:open-directory'), 'server directory event');
    const folder = events.slice(prior).find(event => event.channel === 'host:open-directory').args[0];
    const result = await http(`/api/core/files?path=${encodeURIComponent(folder)}`); assert.equal(result.response.status, 200); assert.ok(result.value.entries.some(entry => entry.name === 'cyrene.sqlite' && !entry.directory));
  });
  for (const mode of ['work', 'code']) await check(`${mode} executes tool calls and persists file/review evidence`, async () => { const result = await run(sessions[mode], `case:write-${mode}`); assert.equal(await readFile(path.join(workspace, `proof-${mode}.txt`), 'utf8'), `shared-core-${mode}`); assert.ok(result.stream.some(event => event.type === 'TOOL_CALL_START')); assert.ok(await invoke('review:get', result.ack.runId)); const session = await invoke('chats:get', sessions[mode].id); assert.ok(session.messages.some(message => message.role === 'model')); });
  await check('Web exposes and executes the channel attachment tool without guessing a recipient', async () => {
    assert.ok((await invoke('tool:get-catalog')).some(tool => tool.id === 'channel_send_file'));
    const start = requests.length;
    const result = await run(sessions.work, 'case:channel-file 把报告微信发给我');
    assert.ok(result.stream.some(event => event.type === 'TOOL_CALL_START' && event.toolCallName === 'channel_send_file'));
    const toolMessage = requests.slice(start).flatMap(request => request.messages ?? []).find(message => message.role === 'tool' && String(message.content).includes('没有唯一的渠道收件目标'));
    assert.ok(toolMessage, 'unbound Web send must return the real missing-target error to the model');
  });
  await check('Learn routes through Harness and exposes exam tools after discovery', async () => {
    const start = requests.length;
    const result = await run(sessions.learn, 'case:learn');
    const outgoing = requests.slice(start);
    const hasExamTool = request => request?.tools?.some(tool => tool.function?.name === 'learn_exam_create_plan');
    if (!hasExamTool(outgoing[0])) {
      assert.ok(result.stream.some(event => event.type === 'TOOL_CALL_START' && event.toolCallName === 'tool_search'));
    }
    assert.ok(outgoing.some(hasExamTool), 'the exam tool declaration must reach the model');
  });
  await check('Learn exam is authored, answered with hidden solutions, submitted and graded', async () => {
    const prior = events.length; await run(sessions.learn, 'case:exam');
    const created = events.slice(prior).find(event => event.channel === 'learn-exam:created')?.args[0]; assert.ok(created?.examId, 'exam creation event');
    assert.equal(await invoke('browser-panel:open-exam', created), true);
    for (let attempt = 0; attempt < 50 && !events.slice(prior).some(event => event.channel === 'browser-panel:open-for-control'); attempt++) await delay(20);
    assert.ok(events.slice(prior).some(event => event.channel === 'browser-panel:open-for-control'), 'exam opens the browser inspector');
    const browser = await invoke('browser-panel:get-state'), tab = browser.tabs.find(tab => tab.id === browser.activeTabId);
    const token = new URL(tab.url, base).searchParams.get('token'); assert.ok(token);
    const page = async (channel, ...args) => { const result = await http('/api/core/invoke', 'POST', { channel, args, pageToken: token }, { 'X-Cyrene-Client': clientToken }); if (result.value.error === 'E_LEARN_EXAM_PAGE_FORBIDDEN') return result.value; assert.equal(result.response.status, 200, JSON.stringify(result.value)); return result.value; };
    assert.equal((await invoke('learn-exam-page:get')).error, 'E_LEARN_EXAM_PAGE_FORBIDDEN');
    const view = await page('learn-exam-page:get'); assert.equal(view.ok, true); assert.ok(!JSON.stringify(view).includes('correctOptionId'));
    const question = view.exam.questions[0]; assert.equal((await page('learn-exam-page:save-answer', { questionId: question.id, answer: { value: question.options[0].id } })).ok, true);
    assert.equal((await page('learn-exam-page:save-navigation', { activeQuestionId: question.id, flaggedQuestionIds: [question.id] })).ok, true);
    assert.equal((await page('learn-exam-page:submit')).shouldStartGrading, true); assert.equal((await page('learn-exam-page:submit')).shouldStartGrading, false);
    assert.equal((await page('learn-exam-page:save-answer', { questionId: question.id, answer: null })).ok, false);
    await run(sessions.learn, `case:grade ${created.examId}`);
    const graded = await page('learn-exam-page:get'); assert.equal(graded.exam.status, 'graded'); assert.equal(graded.exam.gradingResult.totalScore, 10);
    await invoke('browser-panel:close-tab', tab.id); assert.equal((await page('learn-exam-page:get')).error, 'E_LEARN_EXAM_PAGE_FORBIDDEN');
  });
  await check('Subagent performs an actual child run and persists its transcript', async () => {
    const start = requests.length; await run(sessions.work, 'case:subagent'); assert.ok(requests.slice(start).some(request => JSON.stringify(request.messages).includes('case:child')));
    const database = new DatabaseSync(path.join(data, 'cyrene.sqlite'), { readOnly: true });
    let task;
    try { task = database.prepare('SELECT id FROM task_sessions WHERE parent_conversation_id=?').get(sessions.work.id); }
    finally { database.close(); }
    assert.ok(task, 'child task is persisted in SQLite');
    const saved = await invoke('task-session:get', { taskId: task.id, parentConversationId: sessions.work.id }); assert.equal(saved.status, 'completed'); assert.ok(saved.messages.length > 0);
  });
  await check('Skill instructions are invoked and reach the next model request', async () => { const start = requests.length; await run(sessions.work, 'case:skill'); assert.ok(requests.slice(start).some(request => request.messages?.some(message => message.role === 'tool' && JSON.stringify(message.content).includes('PARITY_SKILL_INSTRUCTIONS')))); });
  await check('Plugin executes and its panel bridge is served in an isolated sandbox', async () => {
    const start = requests.length; await run(sessions.work, 'case:plugin'); assert.ok(requests.slice(start).some(request => request.messages?.some(message => message.role === 'tool' && String(message.content).includes('plugin-executed'))));
    const panel = await http('/api/plugin-panel/parity-plugin/panel.html'); assert.equal(panel.response.status, 200); assert.ok(panel.value.includes('window.CyrenePanel')); assert.ok(panel.value.includes('nonce=')); assert.ok(panel.response.headers.get('content-security-policy').includes('sandbox allow-scripts'));
    assert.equal((await http('/api/plugin-panel/parity-plugin/.cyrene/panel-bridge.js')).response.status, 200);
    assert.equal((await http('/api/core/resource?url=' + encodeURIComponent('cyrene-plugin://parity-plugin/panel.html'))).response.status, 403);
    await invoke('plugins:set-enabled', 'parity-plugin', false); assert.ok(!(await invoke('tool:get-catalog')).some(tool => tool.id === 'parity-plugin_echo'));
  });
  await check('Tools and Skill mode overrides persist', async () => { await invoke('tool:set-mode-override', { toolId: 'Read', mode: 'code', enabled: false }); assert.equal((await invoke('tool:get-mode-overrides')).Read.code, false); const skills = await invoke('skill:list'); assert.ok(skills.length > 0); await invoke('skill:set-mode-override', { skillId: skills[0].id, mode: 'learn', enabled: false }); assert.equal((await invoke('skill:get-mode-overrides'))[skills[0].id].learn, false); });
  await check('Invalid session model changes are rejected atomically', async () => { const result = await invoke('chats:set-session-model', { id: sessions.chat.id, model: 'not-in-profile' }); assert.equal(result.ok, false); assert.equal((await invoke('chats:get', sessions.chat.id)).model, 'fixture-model'); });
  await check('Knowledge base indexes files and returns actual documents/search hits', async () => { const file = path.join(workspace, 'knowledge.md'); await writeFile(file, '量子验收资料\nThe parity nebula document'); const state = await invoke('knowledge:create-collection', { name: 'Parity collection', scope: { kind: 'global' } }); const id = state.collections.at(-1).id; await invoke('knowledge:add-paths', id, [{ kind: 'file', path: file }]); await invoke('knowledge:refresh-collection', id); const documents = await invoke('knowledge:list-documents', id); assert.ok(Array.isArray(documents) && documents.length === 1); const hits = await invoke('knowledge:search', 'nebula', id); assert.ok(JSON.stringify(hits).includes('knowledge.md')); });
  await check('Scheduled task enforces its allow list, runs Harness and writes history/notification', async () => {
    const start = requests.length;
    const task = await invoke('scheduler:add', { title: 'Parity scheduled', prompt: 'case:scheduled', mode: 'work', enabled: true, toolMode: 'allow-list', allowedToolIds: [], workspaceBinding: { workspaceRoot: workspace, displayName: 'Fixture' }, schedule: { kind: 'daily', timeOfDay: '08:00' } }); assert.equal(task.ok, true, JSON.stringify(task));
    const fired = await invoke('scheduler:fire-now', task.value.id); assert.equal(fired.ok, true, JSON.stringify(fired)); const history = await invoke('scheduler:get-history', task.value.id, 10); assert.ok(history.value?.some(entry => entry.status === 'success'), JSON.stringify(history));
    assert.ok(!requests.slice(start).some(request => request.tools?.some(tool => tool.function?.name === 'Write')));
    const toast = (await invoke('toast:get-all')).find(item => item.kind === 'task-finished'); assert.ok(toast); await send('toast:dismissed', toast.id); assert.ok(!(await invoke('toast:get-all')).some(item => item.id === toast.id));
  });
  await check('Conversation rename/pin, idempotent queue, edit/claim and deletion work', async () => {
    const session = await invoke('chats:create', { title: 'Queue fixture', mode: 'chat' });
    assert.equal((await invoke('chats:rename', { id: session.id, title: 'Renamed fixture' })).title, 'Renamed fixture'); assert.equal((await invoke('chats:set-pinned', { id: session.id, pinned: true })).pinned, true);
    const entry = { id: 'queue-1', rawContent: 'before edit', visibleContent: 'before edit' };
    assert.equal((await invoke('chats:pending-enqueue', { sessionId: session.id, entry })).enqueued, true); assert.equal((await invoke('chats:pending-enqueue', { sessionId: session.id, entry })).enqueued, false);
    assert.equal((await invoke('chats:pending-edit', { sessionId: session.id, messageId: entry.id, rawContent: 'after edit' })).ok, true);
    const claimed = await invoke('chats:pending-claim', session.id); assert.equal(claimed.claimed, true); assert.equal(claimed.visibleContent, 'after edit');
    assert.equal((await invoke('chats:pending-complete-dispatch', { sessionId: session.id, messageId: entry.id })).ok, true); assert.equal((await invoke('chats:pending-list', session.id)).length, 0);
    assert.equal(await invoke('chats:delete', session.id), true); assert.equal(await invoke('chats:get', session.id), null);
  });
  await check('An explicitly referenced old conversation supplies only its visible text for the claimed Web turn', async () => {
    const { memoryMode } = await invoke('settings:get-config');
    assert.equal((await invoke('settings:save-config', { memoryMode: 'off' })).memoryMode, 'off');
    try {
      const destination = await invoke('chats:create', { title: 'Reference destination', mode: 'chat' });
      const unrelated = await invoke('chats:create', { title: 'Unrelated reference fixture', mode: 'chat' });
      const unrelatedText = 'case:reference-unrelated UNRELATED_CONVERSATION_MARKER';
      await run(unrelated, unrelatedText);
      const choices = await invoke('chats:list', { mode: 'chat', forReference: true });
      assert.ok(choices.some(item => item.id === legacyConversation.id));
      assert.equal(await invoke('chats:check-reference', { sourceId: legacyConversation.id }), true);
      assert.equal(await invoke('chats:check-reference', { sourceId: legacyConversation.id, destinationId: destination.id }), true);
      assert.equal(await invoke('chats:check-reference', { sourceId: destination.id, destinationId: destination.id }), false);
      assert.equal(await invoke('chats:check-reference', { sourceId: 'missing-reference' }), false);

      async function claimReference(conversationReferenceId, text) {
        const entry = { id: `queued-${randomUUID()}`, rawContent: text, visibleContent: text, conversationReferenceId };
        const queued = await invoke('chats:pending-enqueue', { sessionId: destination.id, entry });
        assert.equal(queued.enqueued, true, JSON.stringify(queued));
        const claim = await invoke('chats:pending-claim', destination.id);
        assert.equal(claim.claimed, true, JSON.stringify(claim));
        assert.equal(claim.session.pendingDispatch.conversationReferenceId, conversationReferenceId);
        return entry.id;
      }

      const question = 'case:reference-selected 请接续我选的旧会话。';
      const turnId = await claimReference(legacyConversation.id, question);
      let start = requests.length;
      await run(destination, question, { turnId });
      const outgoing = requests.slice(start).find(request => request.stream);
      assert.ok(outgoing, 'the explicitly quoted turn must reach the model');
      const referencedUser = outgoing.messages.find(message => fixtureUserText(message).startsWith(question));
      assert.ok(referencedUser, 'the reference must be attached to the selected user turn');
      assert.match(referencedUser.content, /selected_conversation_excerpt/);
      assert.match(referencedUser.content, /legacy question/);
      assert.match(referencedUser.content, /legacy reply/);
      assert.doesNotMatch(JSON.stringify(outgoing.messages), /UNRELATED_CONVERSATION_MARKER|HIDDEN_REFERENCE_CONTEXT_MARKER|HIDDEN_REFERENCE_REASONING_MARKER/);
      const saved = await invoke('chats:get', destination.id);
      assert.deepEqual(saved.messages.filter(message => message.role === 'user').map(message => message.content), [question]);
      assert.doesNotMatch(JSON.stringify(saved.messages), /selected_conversation_excerpt|legacy question|legacy reply/);
      assert.deepEqual(saved.messages.find(message => message.role === 'model')?.companionReferences?.find(reference => reference.kind === 'conversation'), {
        kind: 'conversation', conversationId: legacyConversation.id, title: legacyConversation.title,
      });
      assert.equal((await invoke('chats:pending-complete-dispatch', { sessionId: destination.id, messageId: turnId })).ok, true);

      start = requests.length;
      await run(destination, 'case:reference-next 普通后续问题。');
      const next = requests.slice(start).find(request => request.stream);
      assert.ok(next, 'the following ordinary turn must reach the model');
      assert.doesNotMatch(JSON.stringify(next.messages), /selected_conversation_excerpt|legacy question|legacy reply/);

      start = requests.length;
      await run(destination, 'case:reference-forged 尝试未经队列授权的引用。', { conversationReferenceId: unrelated.id });
      const forged = requests.slice(start).find(request => request.stream);
      assert.ok(forged, 'the forged field must not change ordinary AGUI execution');
      assert.doesNotMatch(JSON.stringify(forged.messages), /selected_conversation_excerpt|UNRELATED_CONVERSATION_MARKER/);

      const staleQuestion = 'case:reference-deleted 请读取已经删除的来源。';
      const staleTurnId = await claimReference(unrelated.id, staleQuestion);
      assert.equal(await invoke('chats:delete', unrelated.id), true);
      start = requests.length;
      await assert.rejects(() => run(destination, staleQuestion, { turnId: staleTurnId }), /引用的旧会话已不可用/);
      assert.ok(!requests.slice(start).some(request => request.stream || JSON.stringify(request.messages).includes(staleQuestion)), 'a deleted reference must stop before reaching the model');
    } finally {
      await invoke('settings:save-config', { memoryMode });
    }
  });
  await check('Ordinary Chat can search and read past conversations through the model tools', async () => {
    const { memoryMode } = await invoke('settings:get-config');
    assert.equal(memoryMode, 'summary');
    assert.equal((await invoke('settings:get-general')).chatToolsEnabled, false);
    const destination = await invoke('chats:create', { title: 'Chat history tools fixture', mode: 'chat' });
    let start = requests.length;
    const result = await run(destination, 'case:history-agent 帮我找出之前讨论兼容性时，你当时原话怎么回答的？');
    const sent = requests.slice(start).filter(request => request.stream);
    assert.ok(sent.length >= 3, 'search and read results must each reach a subsequent model request');
    assert.doesNotMatch(JSON.stringify(sent[0].messages), /legacy question|legacy reply/);
    const calls = result.stream.filter(event => event.type === 'TOOL_CALL_START').map(event => event.toolCallName);
    assert.ok(calls.indexOf('search_chat_history') !== -1 && calls.indexOf('read_chat_history') > calls.indexOf('search_chat_history'));
    const found = sent.map(request => readToolResult(request.messages, 'search_chat_history')).find(Boolean);
    const read = sent.map(request => readToolResult(request.messages, 'read_chat_history')).find(Boolean);
    assert.equal(found?.items?.[0]?.conversationId, legacyConversation.id);
    assert.equal(read?.conversationId, found.items[0].conversationId);
    assert.deepEqual(read.messages.map(({ role, text }) => ({ role, text })), [
      { role: 'user', text: 'legacy question' }, { role: 'assistant', text: 'legacy reply' },
    ]);
    assert.doesNotMatch(JSON.stringify(read.messages), /HIDDEN_REFERENCE_CONTEXT_MARKER|HIDDEN_REFERENCE_REASONING_MARKER/);
    assert.match(result.stream.filter(event => event.type === 'TEXT_MESSAGE_CONTENT').map(event => event.delta).join(''), /旧对话中的原回答是：legacy reply/);
    const database = new DatabaseSync(path.join(data, 'cyrene.sqlite'), { readOnly: true });
    try {
      const trace = database.prepare("SELECT kind,entry_json FROM transcript_entries WHERE conversation_id=? AND kind IN ('assistant','tool_result')").all(destination.id);
      assert.ok(trace.some(row => row.kind === 'tool_result' && row.entry_json.includes('read_chat_history')));
      assert.doesNotMatch(JSON.stringify(trace.filter(row => row.kind === 'tool_result')), /legacy question|legacy reply|legacy-storage-fixture/);
      assert.ok(trace.some(row => row.kind === 'assistant' && JSON.parse(row.entry_json).historySources?.some(source =>
        source.conversationId === legacyConversation.id && /^[a-f0-9]{64}$/.test(source.revision))));
      assert.doesNotMatch(JSON.stringify(trace.map(row => JSON.parse(row.entry_json).historySources)), /legacy question|legacy reply/);
    } finally { database.close(); }
    const referenceEvent = result.stream.find(event => event.name === 'cyrene.companion.references');
    assert.ok(referenceEvent?.value?.some(reference => reference.kind === 'chat-history' && reference.conversationId === legacyConversation.id));
    const saved = await invoke('chats:get', destination.id);
    assert.ok(saved.messages.some(message => message.companionReferences?.some(reference =>
      reference.kind === 'chat-history' && reference.userTurnId === 'legacy-user')));

    start = requests.length;
    await run(destination, 'case:history-follow-up 谢谢，换个话题。');
    const followUp = requests.slice(start).find(request => request.stream);
    assert.ok(followUp);
    assert.doesNotMatch(JSON.stringify(followUp.messages), /legacy question|legacy-storage-fixture/);

    assert.equal((await invoke('settings:save-config', { memoryMode: 'off' })).memoryMode, 'off');
    try {
      start = requests.length;
      const isolated = await invoke('chats:create', { title: 'Chat history off fixture', mode: 'chat' });
      await run(isolated, 'case:history-off 回忆一下我们之前的聊天。');
      const disabled = requests.slice(start).filter(request => request.stream);
      assert.ok(disabled.length);
      for (const request of disabled) {
        const toolNames = (request.tools ?? []).map(tool => tool.function?.name ?? tool.name);
        assert.ok(!toolNames.includes('search_chat_history') && !toolNames.includes('read_chat_history'));
        assert.doesNotMatch(JSON.stringify(request.messages), /legacy question|legacy reply|search_chat_history|read_chat_history/);
      }
    } finally {
      await invoke('settings:save-config', { memoryMode });
    }
  });
  await check('Avatar and sticker uploads use real file dialogs and media resources', async () => {
    const imagePath = path.join(workspace, 'avatar.png'); await writeFile(imagePath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'));
    const prior = events.length, pending = invoke('cyrene-avatar:upload'); await waitFor(() => events.slice(prior).some(event => event.channel === 'host:dialog'), 'avatar file dialog'); const dialog = events.slice(prior).find(event => event.channel === 'host:dialog').args[0];
    assert.equal((await http('/api/core/dialog', 'POST', { dialogId: dialog.id, value: { canceled: false, filePaths: [imagePath] } }, { 'X-Cyrene-Client': clientToken })).value, true); await pending;
    const avatar = await invoke('cyrene-avatar:get'); assert.ok(avatar?.startsWith('data:image/png;base64,'));
    await invoke('stickers:add', { sourcePath: imagePath, id: 'parity-sticker', description: 'Parity sticker', phrases: ['parity'] });
    const config = await invoke('stickers:get-config'), sticker = config.find(item => item.id === 'parity-sticker');
    assert.ok(sticker); assert.equal((await http('/api/core/resource?url=' + encodeURIComponent(sticker.src))).response.status, 200);
    const builtin = config.find(item => item.builtIn); assert.ok(builtin);
    await assert.rejects(() => invoke('stickers:delete', builtin.id));
    assert.ok((await invoke('stickers:get-config')).find(item => item.id === builtin.id));
    assert.equal((await invoke('stickers:delete', sticker.id)).some(item => item.id === sticker.id), false);
    assert.equal((await invoke('stickers:get-config')).some(item => item.id === sticker.id), false);
    assert.equal(existsSync(path.join(data, 'stickers', 'parity-sticker.png')), false);
    assert.equal((await http('/api/core/resource?url=' + encodeURIComponent(sticker.src))).response.status, 404);
  });
  await check('Local music imports, streams with ranges and accepts browser playback feedback', async () => {
    const wavePath = path.join(workspace, 'parity-audio.wav'), wave = Buffer.alloc(16044);
    wave.write('RIFF', 0); wave.writeUInt32LE(wave.length-8, 4); wave.write('WAVEfmt ', 8); wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22); wave.writeUInt32LE(8000, 24); wave.writeUInt32LE(16000, 28); wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34); wave.write('data', 36); wave.writeUInt32LE(16000, 40); await writeFile(wavePath, wave);
    const prior = events.length, pending = invoke('music:import-local-tracks');
    await waitFor(() => events.slice(prior).some(event => event.channel === 'host:dialog'), 'music import dialog');
    const dialog = events.slice(prior).find(event => event.channel === 'host:dialog').args[0];
    await http('/api/core/dialog', 'POST', {dialogId:dialog.id,value:{canceled:false,filePaths:[wavePath]}}, {'X-Cyrene-Client':clientToken});
    const imported = await pending; assert.equal(imported.ok, true, JSON.stringify(imported)); assert.equal(imported.data.imported, 1);
    const cached = await invoke('music:get-cached-tracks'); assert.equal(cached.ok, true); const track = cached.data.find(track => track.name === 'parity-audio'); assert.ok(track);
    assert.equal((await invoke('music:play-track', track.id)).ok, true);
    const source = await invoke('web:audio-get'); assert.ok(source.sourceId && source.src.startsWith('/api/core/audio'));
    const stream = await fetch(base+source.src,{headers:{Cookie:cookie,Range:'bytes=0-43'}}); assert.equal(stream.status,206); const header=Buffer.from(await stream.arrayBuffer()); assert.equal(header.toString('ascii',0,4),'RIFF'); assert.equal(header.length,44);
    assert.equal(await invoke('web:audio-state',{sourceId:source.sourceId,loaded:true,paused:false,position:0.25,duration:1,volume:70}),true);
    const playing = await invoke('web:audio-get'); assert.equal(playing.position,0.25); assert.equal(playing.loaded,true);
    await waitFor(()=>events.some(event=>event.channel==='music:playback:state'&&event.args[0]?.position===0.25),'shared music playback event');
    assert.equal((await invoke('music:playback:pause')).ok,true); assert.ok(events.some(event=>event.channel==='web:audio-command'&&event.args[0]?.command==='pause'));
    assert.equal((await invoke('music:playback:stop')).ok,true);
  });
  await check('QQ authenticated reverse WebSocket dispatches a real model reply and logs it', async () => {
    const reserve = createServer(); await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve)); const port = reserve.address().port; await new Promise(resolve => reserve.close(resolve));
    await invoke('channels:save-config', { qq: { enabled: true, listenMode: 'loopback', port, accessToken: 'fixture-onebot', allowedPrivateUserIds: ['1000'], allowedGroupIds: [] }, ttsEnabled: false }); await invoke('channels:restart');
    const actions = [], gateway = new WebSocket(`ws://127.0.0.1:${port}/onebot/v11/ws`, { headers: { Authorization: 'Bearer fixture-onebot', 'X-Self-ID': '9000' } });
    gateway.on('message', raw => { const action = JSON.parse(String(raw)); actions.push(action); const result = action.action === 'get_login_info' ? { user_id: 9000, nickname: 'Fixture QQ' } : action.action === 'get_version_info' ? { app_name: 'NapCat', app_version: '4.8.115', protocol_version: 'v11' } : { message_id: 'fixture-reply' }; gateway.send(JSON.stringify({ status: 'ok', retcode: 0, echo: action.echo, data: result })); });
    try { await new Promise((resolve, reject) => { gateway.once('open', resolve); gateway.once('error', reject); }); await waitFor(() => actions.some(action => action.action === 'get_version_info'), 'QQ handshake');
      const question = 'case:channel 记得之前聊过的兼容性问题吗？';
      const start = requests.length;
      gateway.send(JSON.stringify({ time: Math.floor(Date.now() / 1000), self_id: 9000, post_type: 'message', message_type: 'private', message_id: 'qq-proof', user_id: 1000, sender: { user_id: 1000, nickname: 'Fixture' }, message: [{ type: 'text', data: { text: question } }] }));
      await waitFor(() => actions.some(action => action.action === 'send_private_msg'), 'QQ model reply', 30000); assert.ok(JSON.stringify(actions).includes('昔涟在这里'));
      const channelRequests = requests.slice(start).filter(request => request.stream && JSON.stringify(request.messages).includes(question));
      assert.ok(channelRequests.length, 'the QQ question must reach the real shared model transport');
      assert.doesNotMatch(JSON.stringify(channelRequests), /search_chat_history|read_chat_history|legacy question|legacy reply/);
      assert.ok(JSON.stringify(await invoke('channels:log:get', 100)).includes('case:channel')); const bindings = await invoke('channels:context-bindings:get'); assert.ok(JSON.stringify(bindings).includes('1000'));
    } finally { gateway.close(); await invoke('channels:save-config', { qq: { enabled: false } }); await invoke('channels:restart'); }
  });
  await check('Memory edits and moments use original persistent stores', async () => { await invoke('memory-panel:save-l0', { preferredName: 'Parity updated' }); assert.equal((await invoke('memory-panel:get-data')).l0.preferredName, 'Parity updated'); const post = await invoke('moments:create-post', { text: 'Parity post' }); assert.equal(post.applied, true, JSON.stringify(post)); assert.ok(JSON.stringify(await invoke('moments:list')).includes('Parity post')); });
  await check('Usage report records actual model requests and token usage', async () => { const usage = await invoke('token-usage:get', 7); const model = usage.models.find(model => model.model === 'fixture-model'); assert.ok(model?.input > 0 && model.output > 0 && model.requests > 0); });
  await check('Server browser loads and snapshots an actual page', async () => {
    const page = createServer((_req, res) => res.end('<!doctype html><title>Parity page</title><button id="parity" onclick="this.textContent=\'Clicked\'">Click fixture</button>'));
    await new Promise(resolve => page.listen(0, '127.0.0.1', resolve));
    try {
      const navigation = await invoke('browser-panel:navigate', `http://127.0.0.1:${page.address().port}`);
      assert.equal(navigation.ok, true, JSON.stringify({ navigation, browser: await invoke('browser-panel:get-state'), browserCache: process.env.PLAYWRIGHT_BROWSERS_PATH ?? 'default' }));
      const shot = await invoke('web:browser-screenshot'); assert.ok(shot.src.startsWith('data:image/jpeg;base64,'));
    } finally { await new Promise(resolve => page.close(resolve)); }
  });
  await check('Element picker retains its observation for subsequent CSS reads', async () => {
    const page = createServer((_req, res) => res.end('<!doctype html><title>Picker fixture</title><style>button{width:140px;height:40px;background:rgb(20,30,40)}</style><button>Pick fixture</button>'));
    await new Promise(resolve => page.listen(0, '127.0.0.1', resolve));
    try {
      await invoke('browser-panel:navigate', `http://127.0.0.1:${page.address().port}`);
      const prior = events.length; assert.equal(await invoke('browser-panel:start-element-picker'), true);
      await invoke('web:browser-input', {type:'click',x:60,y:25});
      await waitFor(() => events.slice(prior).some(event => event.channel === 'browser-panel:element-selected'), 'picker selected event');
      const selected = events.slice(prior).find(event => event.channel === 'browser-panel:element-selected').args[0], start = requests.length;
      const result = await run(sessions.work, `case:picker-css obs=${selected.observationId} ref=${selected.ref}`);
      assert.ok(JSON.stringify(requests.slice(start)).includes('CSS 读取结果'), 'CSS preview reaches model');
      const output = await cssOutput(result.ack.runId); assert.ok(output.includes('computedStyle') && output.includes('matchedRules'), 'full CSS remains readable as a tool artifact');
    } finally { await new Promise(resolve => page.close(resolve)); }
  });
  await check('Browser control clicks a real local page and sends its screenshot only during the live run', async () => {
    let clicked = 0;
    const page = createServer((req, res) => { if (req.url === '/clicked') { clicked++; res.end('ok'); } else res.end('<!doctype html><title>Control fixture</title><button onclick="fetch(\'/clicked\')">Click fixture</button>'); });
    await new Promise(resolve => page.listen(0, '127.0.0.1', resolve));
    try {
      await invoke('browser-panel:navigate', `http://127.0.0.1:${page.address().port}`);
      const first = requests.length;
      const result = await run(sessions.work, 'case:browser');
      assert.equal(clicked, 1);
      assert.ok((await cssOutput(result.ack.runId)).includes('matchedRules'), 'matched CSS rules are preserved');
      const imageRequests = requests.slice(first).filter(request => request.messages?.some(message =>
        Array.isArray(message.content) && message.content.some(part => part.image_url?.url.startsWith('data:image/png;base64,'))));
      assert.ok(imageRequests.length > 0, 'the live main model receives a real browser screenshot');
      const content = imageRequests[0].messages.find(message => Array.isArray(message.content) && message.content.some(part => part.image_url)).content;
      const url = content.find(part => part.image_url).image_url.url;
      assert.ok(Buffer.from(url.split(',')[1], 'base64').subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
      assert.equal((await invoke('chats:get', sessions.work.id)).messages.some(message => JSON.stringify(message).includes(url)), false);
      const next = requests.length;
      await run(sessions.work, 'case:after-view');
      assert.ok(requests.slice(next).every(request => !JSON.stringify(request.messages).includes(url)), 'the next run cannot replay the screenshot');
    } finally { await new Promise(resolve => page.close(resolve)); }
  });
  await check('Authenticated Web agent starts an actual persistent background shell job', async () => {
    await run(sessions.work, 'case:shell-background');
    await waitFor(() => existsSync(backgroundPidFile), 'background shell process startup');
    backgroundPid = Number(await readFile(backgroundPidFile, 'utf8')); assert.ok(backgroundPid > 0);
    const record = shellRecord(); assert.equal(record?.status, 'running'); backgroundJobId = record.jobId;
  });
  await check('SQLite restart retains transcripts, stopped shell jobs, child tasks, usage and idempotency receipts', async () => {
    const before = await invoke('chats:get', sessions.chat.id), usage = await invoke('token-usage:get', 366);
    await handle.close(); socket = undefined; clientToken = '';
    // Shutdown flushes pending summary memory, which can legitimately add model
    // usage. Compare the durable post-flush rows across restart, not a stale UI snapshot.
    const readUsageRows = () => {
      const db = new DatabaseSync(path.join(data, 'cyrene.sqlite'), { readOnly: true });
      try { return db.prepare('SELECT * FROM token_usage ORDER BY day, model').all(); }
      finally { db.close(); }
    };
    const shutdownUsage = readUsageRows();
    const stopped = shellRecord(backgroundJobId);
    assert.equal(stopped.status, 'stopped'); assert.equal(stopped.reason, 'app_exiting'); assert.ok(stopped.endedAtMs);
    await waitFor(() => {
      try { process.kill(backgroundPid, 0); return false; }
      catch (error) { if (error.code === 'ESRCH') return true; throw error; }
    }, 'background shell process termination');
    backgroundStopped = true;
    handle = createWebServer(options); await new Promise(resolve => handle.server.listen(0, '127.0.0.1', resolve)); base = `http://127.0.0.1:${handle.server.address().port}`;
    const login = await http('/api/auth/login', 'POST', { username: 'admin', password: '123456' }); assert.equal(login.response.status, 200); cookie = login.response.headers.get('set-cookie').split(';')[0];
    socket = new WebSocket(base.replace('http:', 'ws:') + '/ws', { headers: { Cookie: cookie } });
    socket.on('message', raw => { const event = JSON.parse(String(raw)); if (event.type === 'ready') clientToken = event.clientToken; if (event.type === 'CORE_EVENT') events.push(event); });
    await waitFor(() => clientToken, 'restart websocket handshake'); await handle.startChannels();
    assert.equal((await invoke('stickers:get-config')).some(item => item.id === 'parity-sticker'), false);
    assert.deepEqual(shellRecord(backgroundJobId), stopped, 'normal shutdown history must survive startup recovery');
    const after = await invoke('chats:get', sessions.chat.id); assert.deepEqual(after.messages, before.messages);
    assert.deepEqual(readUsageRows(), shutdownUsage);
    const restoredUsage = await invoke('token-usage:get', 366);
    for (const model of usage.models) {
      const restored = restoredUsage.models.find(item => item.model === model.model);
      assert.ok(restored && restored.input >= model.input && restored.requests >= model.requests);
    }
    const task = await invoke('task-session:get', { taskId: legacyTask.id, parentConversationId: legacyConversation.id }); assert.equal(task.resultText, legacyTask.resultText);
    const count = requests.length, duplicate = await invoke('agui:run', replayInput); assert.equal(duplicate.duplicate, true); assert.equal(duplicate.runId, replayRunId); assert.equal(requests.length, count);
    assert.deepEqual((await invoke('chats:get', legacyConversation.id)).messages.map(message => message.content), ['legacy question', 'legacy reply']);
    for (const [file, content] of legacyFiles) assert.deepEqual(JSON.parse(await readFile(path.join(data, file), 'utf8')), content);
  });
  await check('Logout revokes the established WebSocket', async () => { let closed = false; socket.once('close', code => { closed = code === 1008; }); await http('/api/auth/logout', 'POST'); await waitFor(() => closed, 'logout websocket revocation'); assert.equal((await http('/api/core/capabilities', 'POST', {})).response.status, 401); });
  if (!historyOnly) {
    await mkdir('docs/verification', { recursive: true });
    await writeFile('docs/verification/shared-core-parity-results.json', JSON.stringify({ at: new Date().toISOString(), dataDir: data, results, requests: requests.map(request => ({ model: request.model, stream: request.stream, tools: request.tools?.map(tool => tool.function?.name || tool.name) })), handlerCount: runtimeCapabilities.handlers?.length ?? null, engine: runtimeCapabilities.engine }, null, 2));
  }
  console.log('ALL PASSED', results.length, 'checks; fixture data retained at', data);
} catch (error) { console.error('FAIL', error); console.error('Recent core logs:', logs.slice(-8).join('\n')); console.error('Request diagnostics:', JSON.stringify(requests.slice(-2).map(body => ({ model: body.model, user: body.messages?.map(message => ({ role: message.role, text: JSON.stringify(message.content).slice(0, 150), cases: JSON.stringify(message.content).match(/case:[\w-]+/g) })) })), null, 2)); console.error('Fixture:', data); process.exitCode = 1; }
finally {
  try { socket?.close(); if (handle.server.listening) await handle.close(); }
  finally {
    // Also clean up our own fixture child when an assertion fails before shutdown.
    if (!backgroundStopped && existsSync(backgroundPidFile)) {
      const pid = Number(readFileSync(backgroundPidFile, 'utf8'));
      if (Number.isSafeInteger(pid) && pid > 0) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    }
    await new Promise(resolve => fixtureModel.close(resolve));
  }
}

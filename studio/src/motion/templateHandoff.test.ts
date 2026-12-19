// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cloudMcpConflictPolicy } from '../../../shared/cloud-mcp-connection-policy';
import { translate } from '../i18n/messages';
import type { GalleryTemplate } from '../../../shared/catalog';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { motionApi } from './useWorkspace';
import { TemplatePreparationBlockedError, findPreparedTemplate, prepareTemplateProject, preparedTemplateProjects, pendingTemplateProjects, rememberTemplateRequest, forgetTemplateRequest, templateHandoffPrompt, templateHandoffEnabled } from './templateHandoff';

vi.mock('./useWorkspace', () => ({ motionApi: vi.fn() }));
const api = vi.mocked(motionApi);
const template = { id: 'product-promo', title: 'Product Promo', hasHtmlProject: true, tags: [], kind: 'prism' } as unknown as GalleryTemplate;
const catalog = (id = 'operation-one', source = template.id) => ({ projects: [{ id: 'original-A', title: 'Original' }, { id: 'new-P', title: 'Product Promo' }], sessions: [{ id, templateId: source, activeArtifactId: 'artifact-one', artifacts: [{ id: 'artifact-one', projectId: 'new-P' }] }] });
afterEach(() => { setCachedCloudDisklessMode(null); api.mockReset(); sessionStorage.clear(); });

it('refuses to create a project from reference-only guidance', async () => {
  await expect(prepareTemplateProject({ ...template, hasHtmlProject: false }, 'original-A', 'operation-one')).rejects.toThrow('只有参考说明');
  expect(api).not.toHaveBeenCalled();
});
it('reuses the exact completed operation instead of making a second project', async () => {
  api.mockResolvedValue(catalog());
  const result = await prepareTemplateProject(template, 'original-A', 'operation-one');
  expect(result).toMatchObject({ projectId: 'new-P', originalProjectId: 'original-A', requestId: 'operation-one', templateId: template.id });
  expect(api).toHaveBeenCalledTimes(1);
  expect(preparedTemplateProjects()).toEqual([result]);
});
it('keeps the explicit session identity and save guard when creating an independent project', async () => {
  api.mockResolvedValueOnce({ projects: [], sessions: [] })
    .mockResolvedValueOnce({ sessionId: 'operation-one' })
    .mockResolvedValueOnce({ revision: 'revision-A', projectId: 'original-A' })
    .mockResolvedValueOnce({ projectId: 'new-P', projectTitle: 'Product Promo' });
  const result = await prepareTemplateProject(template, 'original-A', 'operation-one');
  expect(JSON.parse(api.mock.calls[1][1]!.body as string)).toMatchObject({ id: 'operation-one', templateId: 'product-promo' });
  expect(api.mock.calls[3][0]).toBe('/sessions/operation-one/artifacts');
  expect(JSON.parse(api.mock.calls[3][1]!.body as string)).toEqual({ templateId: 'product-promo', projectType: 'template', requestId: 'operation-one', expectedRevision: 'revision-A', expectedProjectId: 'original-A' });
  expect(result.projectId).not.toBe(result.originalProjectId);
});
it('clones the exact cloud template without loading the current project', async () => {
  setCachedCloudDisklessMode(true);
  const editable = { ...template, id: 'motion-cms-id' };
  api.mockResolvedValueOnce({ projects: [], sessions: [] })
    .mockResolvedValueOnce({ sessionId: 'operation-one' })
    .mockResolvedValueOnce({ projectId: 'new-P', projectTitle: 'CMS template' });
  const result = await prepareTemplateProject(editable, 'original-A', 'operation-one');
  expect(api.mock.calls.map(([url]) => url)).toEqual(['/projects', '/sessions', '/sessions/operation-one/artifacts']);
  expect(JSON.parse(api.mock.calls[2][1]!.body as string)).toEqual({
    templateId: editable.id, projectType: 'template', requestId: 'operation-one',
  });
  expect(result).toMatchObject({ templateId: editable.id, projectId: 'new-P' });
});
it('reports a refused clone as a known failure so the dialog can show the catalog error', async () => {
  api.mockResolvedValueOnce({ projects: [], sessions: [] })
    .mockResolvedValueOnce({ sessionId: 'operation-one' })
    .mockResolvedValueOnce({ projectId: '', revision: '' })
    .mockRejectedValueOnce(Object.assign(new Error('Source files unavailable'), { code: 'TEMPLATE_MEDIA_UNAVAILABLE' }));
  await expect(prepareTemplateProject(template, undefined, 'operation-one')).rejects.toBeInstanceOf(TemplatePreparationBlockedError);
  expect(preparedTemplateProjects()).toEqual([]);
});
it('does not guess a result from another operation or another selected source', async () => {
  api.mockResolvedValueOnce(catalog('a-newer-operation')).mockResolvedValueOnce(catalog('operation-one', 'nyt-graph'));
  expect(await findPreparedTemplate(template, 'original-A', 'operation-one')).toBeNull();
  expect(await findPreparedTemplate(template, 'original-A', 'operation-one')).toBeNull();
  expect(preparedTemplateProjects()).toEqual([]);
});
it('keeps the four sections and exact reference identity in the instruction', () => {
  const text = templateHandoffPrompt({ ...template, id: 'reference-id', hasHtmlProject: false }, 'zh-CN');
  for (const section of ['使用说明：', '指定模板：', '创作要求：', '我的要求：']) expect(text).toContain(section);
  expect(text).toContain('reference-id');
  expect(text).toContain('没有原片工程');
  expect(text).toContain('返回准确工程链接');
  expect(text).not.toContain('基于完整模板');
});

it.each([
  ['ja', '使用方法：', '編集可能なプロジェクト', '参照動画', ['必須素材', '無音', '同じプロジェクト']],
  ['ko', '사용 안내:', '편집 가능한 프로젝트', '참고 영상', ['필수 자료', '무음', '같은 프로젝트']],
  ['de', 'Anleitung:', 'Editierbares Projekt', 'Videoreferenz', ['fehlendem Material', 'Stille', 'selben Projekt']],
  ['fr', 'Instructions :', 'Projet modifiable', 'Vidéo de référence', ['éléments indispensables', 'muet', 'même projet']],
  ['es', 'Instrucciones:', 'Proyecto editable', 'Vídeo de referencia', ['materiales imprescindibles', 'silencio', 'mismo proyecto']],
  ['it', 'Istruzioni:', 'Progetto modificabile', 'Video di riferimento', ['materiali essenziali', 'silenzio', 'stesso progetto']],
  ['ru', 'Инструкции:', 'Редактируемый проект', 'Видео для примера', ['обязательные материалы', 'тишину', 'этом же проекте']],
  ['tr', 'Talimatlar:', 'Düzenlenebilir proje', 'referans video', ['zorunlu malzemeleri', 'sessiz', 'aynı projede']],
  ['pt-BR', 'Instruções:', 'Projeto editável', 'Vídeo de referência', ['materiais essenciais', 'silêncio', 'mesmo projeto']],
] as const)('keeps %s project and reference instructions and acceptance requirements in the UI language', (locale, intro, editableLabel, referenceLabel, requirements) => {
  const editable = templateHandoffPrompt(template, locale);
  const reference = templateHandoffPrompt({ ...template, id: 'reference-id', hasHtmlProject: false }, locale);
  expect(editable.startsWith(intro)).toBe(true);
  expect(editable).toContain(template.id);
  expect(editable).toContain(editableLabel);
  expect(reference.startsWith(intro)).toBe(true);
  expect(reference).toContain('reference-id');
  expect(reference).toContain(referenceLabel);
  expect(reference).not.toContain(editableLabel);
  for (const requirement of requirements) {
    expect(editable).toContain(requirement);
    expect(reference).toContain(requirement);
  }
});

it('enables the accepted detail flow from the ordinary entry without a preview flag', () => {
  sessionStorage.clear();
  expect(templateHandoffEnabled()).toBe(true);
  sessionStorage.setItem('motion.template-handoff.preview', '0');
  expect(templateHandoffEnabled()).toBe(false);
});

it('ignores malformed stored handoff results without blocking the library', () => {
  sessionStorage.setItem('motion.template-handoff.results', '{"unexpected":true}');
  expect(preparedTemplateProjects()).toEqual([]);
  sessionStorage.setItem('motion.template-handoff.results', '[null,{"projectId":42}]');
  expect(preparedTemplateProjects()).toEqual([]);
});

it('retains only the exact pending request through a remount and clears it after reconciliation', async () => {
  const request = { templateId: template.id, originalProjectId: 'original-A', requestId: 'operation-one' };
  rememberTemplateRequest(request);
  expect(pendingTemplateProjects()).toEqual([request]);
  rememberTemplateRequest(request);
  expect(pendingTemplateProjects()).toHaveLength(1);
  api.mockResolvedValue(catalog());
  expect(await findPreparedTemplate(template, 'original-A', 'operation-one')).toMatchObject({ projectId: 'new-P' });
  expect(pendingTemplateProjects()).toEqual([]);
  rememberTemplateRequest(request);
  forgetTemplateRequest(request.requestId);
  expect(pendingTemplateProjects()).toEqual([]);
});

it('does not interpret an incomplete project lookup as authoritative not-found', async () => {
  api.mockResolvedValue({ projects: [] });
  await expect(findPreparedTemplate(template, 'original-A', 'operation-one')).rejects.toThrow('complete catalog');
});

it('resumes an acknowledged empty session without resubmitting a changed display title', async () => {
  api.mockResolvedValueOnce({ projects: [], sessions: [{ id: 'operation-one', templateId: template.id, title: 'Earlier title', artifacts: [] }] })
    .mockResolvedValueOnce({ revision: 'revision-A', projectId: 'original-A' })
    .mockResolvedValueOnce({ projectId: 'new-P', projectTitle: 'Product Promo' });
  await prepareTemplateProject({ ...template, title: '不同语言的标题' }, 'original-A', 'operation-one');
  expect(api.mock.calls.map(([url]) => url)).toEqual(['/projects', '/project/status?view=summary', '/sessions/operation-one/artifacts']);
  expect(pendingTemplateProjects()).toEqual([]);
});

it('points cloud streamable-http template handoff instructions to /install.md instead of GitHub or /mcp-setup', () => {
  const cloudInfo = { previewUrl: 'https://openmotion.example', transport: { type: 'streamable-http' } };
  const zh = templateHandoffPrompt(template, 'zh-CN', cloudInfo);
  const en = templateHandoffPrompt(template, 'en', cloudInfo);
  expect(zh).toContain('https://openmotion.example/install.md');
  expect(zh).toContain('获得用户明确同意');
  expect(zh).toContain('确认备份可恢复');
  expect(zh).not.toContain('github.com/nexu-io/openmotion');
  expect(zh).not.toContain('/mcp-setup');
  expect(en).toContain('https://openmotion.example/install.md');
  expect(en).toContain('explicit user consent');
  expect(en).toContain('verifying a restorable backup');
  expect(en).not.toContain('github.com/nexu-io/openmotion');
  expect(en).not.toContain('/mcp-setup');
});

it.each([
  ['zh-CN', '确认备份可恢复', '获得用户明确同意', '不要卸载插件', '不用本地工具执行云端任务'],
  ['ja', 'バックアップから復元できることを確認', '明示的な同意', 'プラグインをアンインストールしたり', 'クラウドの作業にローカルツールを使用したりしない'],
  ['ko', '백업에서 복원할 수 있음을 확인', '명시적 동의', '플러그인을 제거하거나', '클라우드 작업에 로컬 도구를 사용하지 마세요'],
  ['de', 'Wiederherstellbarkeit der Sicherung', 'ausdrückliche Zustimmung', 'Deinstalliere niemals Plugins', 'keine lokalen Tools für Cloud-Aufgaben'],
  ['fr', 'sauvegarde est restaurable', 'consentement explicite', 'Ne désinstalle jamais les extensions', 'n’utilise pas les outils locaux'],
  ['es', 'copia permite restaurarla', 'consentimiento explícito', 'Nunca desinstales complementos', 'ni uses herramientas locales'],
  ['it', 'backup sia ripristinabile', 'consenso esplicito', 'Non disinstallare mai i plugin', 'né usare strumenti locali'],
  ['ru', 'возможности восстановления из резервной копии', 'явного согласия', 'Никогда не удаляйте плагины', 'не используйте локальные инструменты'],
  ['tr', 'yedeğin geri yüklenebilir olduğunu doğruladıktan', 'açık onayını', 'Eklentileri asla kaldırmayın', 'bulut görevleri için yerel araçları kullanmayın'],
  ['pt-BR', 'backup permite restaurá-la', 'consentimento explícito', 'Nunca desinstale plugins', 'nem use ferramentas locais'],
] as const)('keeps cloud setup non-destructive and localized in the %s template handoff', (locale, ...safetyRequirements) => {
  const cloudInfo = { previewUrl: 'https://openmotion.example', transport: { type: 'streamable-http' } };
  const policy = translate(locale, cloudMcpConflictPolicy);
  expect(policy).not.toBe(cloudMcpConflictPolicy);
  for (const requirement of safetyRequirements) expect(policy).toContain(requirement);
  for (const item of [template, { ...template, hasHtmlProject: false }]) {
    const prompt = templateHandoffPrompt(item, locale, cloudInfo);
    expect(prompt).toContain('https://openmotion.example/install.md');
    expect(prompt).toContain(policy);
    expect(prompt).not.toContain(cloudMcpConflictPolicy);
    expect(prompt).toContain(item.id);
    const localPrompt = templateHandoffPrompt(item, locale, { transport: { type: 'stdio' } });
    expect(localPrompt).not.toContain(policy);
    expect(localPrompt).not.toContain(cloudMcpConflictPolicy);
  }
});

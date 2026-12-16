import { describe, expect, it } from 'vitest';
import { resolveMotionStudioRedirect } from './motionStudioRoutes';

const project = 'b54344f5-4fbf-4aea-a0f5-d6474acf4035';

describe('Motion Studio routes', () => {
  it.each(['/', '/explore', '/studios/game', '/create/text-to-image', '/design', '/cinema', '/sound', '/scenarios', '/agent', '/models/gpt-image-2', '/brand-kit'])(
    'opens Motion home from %s',
    pathname => expect(resolveMotionStudioRedirect(pathname, '', '')).toBe('/motion'),
  );

  it.each(['/motion', '/templates', '/assets', '/skills', '/settings/about', '/mcp-setup/codex', '/404', '/api/health', '/something-unknown'])(
    'leaves %s to the normal router',
    pathname => expect(resolveMotionStudioRedirect(pathname, '', '')).toBeNull(),
  );

  it('redirects hidden settings and preserves independent presentation parameters', () => {
    expect(resolveMotionStudioRedirect('/settings/subscription', '?embed=1&tracking_context=test', ''))
      .toBe('/settings/general?embed=1&tracking_context=test');
    expect(resolveMotionStudioRedirect('/explore', '?templates=1&embed=1&tracking_context=test', ''))
      .toBe('/motion?embed=1&tracking_context=test&templates=1');
    expect(resolveMotionStudioRedirect('/templates', '?collection=black-friday&embed=1', ''))
      .toBe('/templates?embed=1');
  });

  it('retains legacy project, template and host-chrome references', () => {
    const hash = `#project/${project}?v=1&t=2.3`;
    expect(resolveMotionStudioRedirect('/', `?page=editor&project=${project}&embed=1`, hash))
      .toBe(`/editor/${project}?embed=1${hash}`);
    expect(resolveMotionStudioRedirect(`/editor/${project}`, '?embed=1&hostChrome=1&templates=1', hash)).toBeNull();
    expect(resolveMotionStudioRedirect('/', '?embed=1&hostChrome=1&templates=1', hash)).toBeNull();
  });
});

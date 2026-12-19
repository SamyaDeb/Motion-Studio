/** A plain two-scene film. It uses the files named in the request, so a test can see whether they arrived. */
export function makeFilm({ title = 'Morning light', line = 'Open every day', background = '#14213d', ink = '#fffaf0', accent = '#fca311', request = '', seconds = 6, small = false }) {
  const files = JSON.parse(/<project_files[^>]*>\n([\s\S]*?)\n<\/project_files>/.exec(request)?.[1] ?? '[]');
  const one = role => files.find(file => file.role === role)?.path;
  const logo = one('logo'), font = one('font'), music = one('audio');
  const half = seconds / 2;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
<style>
${font ? `@font-face { font-family: "Film Font"; src: url("${font}"); }` : ''}
html, body { margin: 0; background: ${background}; }
#root { position: relative; width: 1920px; height: 1080px; overflow: hidden; background: ${background}; color: ${ink}; font-family: ${font ? '"Film Font", ' : ''}Inter, sans-serif; }
#logo { position: absolute; left: 860px; top: 190px; width: 200px; height: 200px; }
h1, p { position: absolute; left: 160px; width: 1600px; margin: 0; text-align: center; }
#title { top: 450px; font-size: 120px; line-height: 1.15; }
#line { top: 480px; font-size: 88px; color: ${accent}; }
#bar { position: absolute; left: 860px; top: 700px; width: 200px; height: 12px; background: ${accent}; }
</style></head>
<body><div id="root" data-composition-id="main" data-start="0" data-duration="${seconds}" data-width="1920" data-height="1080">
${logo ? `<img id="logo" class="clip" data-start="0" data-duration="${seconds}" data-track-index="2" src="${logo}" alt="">` : ''}
<h1 id="title" class="clip" data-start="0" data-duration="${half}" data-track-index="0">${title}</h1>
<p id="line" class="clip" data-start="${half}" data-duration="${half}" data-track-index="0">${line}</p>
<div id="bar" class="clip" data-start="0" data-duration="${seconds}" data-track-index="1"></div>
${music ? `<audio id="music" class="clip" data-start="0" data-duration="${seconds}" data-track-index="3" data-volume="0.6" src="${music}"></audio>` : ''}
</div>
<script>
window.__timelines = window.__timelines || {};
const tl = gsap.timeline({ paused: true });
tl.fromTo("#title", { opacity: 0, y: 40 }, { opacity: 1, y: 0, duration: 0.8, ease: "power2.out" }, 0.1);
tl.fromTo("#bar", { scaleX: 0 }, { scaleX: 1, duration: 1, ease: "power2.out" }, 0.3);
tl.fromTo("#line", { opacity: 0, y: 40 }, { opacity: 1, y: 0, duration: 0.8, ease: "power2.out" }, ${half});
window.__timelines["main"] = tl;
</script></body></html>
`;
  // The same film in 1280x720, because an export has the size of the film.
  return small ? html.replace(/(\d+)px/g, (_all, size) => `${Math.round(size * 2 / 3)}px`).replace('data-width="1920" data-height="1080"', 'data-width="1280" data-height="720"') : html;
}

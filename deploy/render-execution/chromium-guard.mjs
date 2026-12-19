const disabledFlags = new Set([
  '--no-sandbox', '--disable-setuid-sandbox', '--no-zygote', '--single-process',
  '--in-process-gpu', '--disable-gpu-sandbox', '--disable-seccomp-filter-sandbox',
  '--disable-site-isolation-trials', '--disable-namespace-sandbox', '--disable-site-isolation', '--disable-seccomp-sandbox',
]);
const protectedFeatures = new Set([
  'isolateorigins', 'site-per-process', 'audioserviceoutofprocess', 'isolatesandboxediframes',
]);
for (const arg of process.argv.slice(2)) {
  const flag = arg.split('=')[0].toLowerCase();
  if (disabledFlags.has(flag)) throw new Error('Unsafe Chromium launch option refused');
  if (flag === '--disable-features') {
    if (!arg.includes('=')) throw new Error('Invalid Chromium feature list');
    for (const feature of arg.slice('--disable-features='.length).split(',')) {
      if (protectedFeatures.has(feature.split(/[:<]/)[0].toLowerCase())) {
        throw new Error('Required Chromium feature disabled');
      }
    }
  }
}

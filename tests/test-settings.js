// Settings suite: persistence (save/restore/reset, warp.settings.v2),
// version tag, toggle accessibility (ARIA + keyboard).
const { BASE, launch, trackErrors, check, checkNoErrors } = require('./common.js');

async function main() {
  const browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  const errors = trackErrors(page);
  await page.goto(BASE, { waitUntil: 'networkidle0' }); // fresh profile => clean storage
  await new Promise((r) => setTimeout(r, 800));

  const results = {};

  const getVals = () => page.evaluate(() => {
    const g = (id) => document.getElementById(id).value;
    const a = (id) => document.getElementById(id).classList.contains('active');
    return {
      speed: g('speedRange'), count: g('countRange'), trails: a('trailsToggle'), rear: a('rearViewToggle'),
      sound: a('soundToggle'), cooling: a('layerToggle-cooling'), master: g('masterRange'), aberr: g('aberrationRange'),
      glow: g('edgeGlowRange'), reverb: g('reverbMixRange'),
      speedDisplay: document.getElementById('speedDisplay').textContent,
      countDisplay: document.getElementById('countDisplay').textContent,
    };
  });

  // 1. Version tag + initial hidden state
  results.versionTag = await page.$eval('#versionTag', (el) => el.textContent);
  results.initialUi = await page.evaluate(() => ({
    panelOpacity: getComputedStyle(document.querySelector('.settings')).opacity,
    iconOpacity: getComputedStyle(document.getElementById('panelToggle')).opacity,
  }));
  results.initial = await getVals();

  // 2. Icon toggles the panel open, then closed
  await page.click('#panelToggle');
  await new Promise((r) => setTimeout(r, 500));
  results.afterIconClick = await page.evaluate(() => ({
    panelOpacity: getComputedStyle(document.querySelector('.settings')).opacity,
    iconOpacity: getComputedStyle(document.getElementById('panelToggle')).opacity,
    ariaExpanded: document.getElementById('panelToggle').getAttribute('aria-expanded'),
    panelInert: document.querySelector('.settings').inert,
  }));

  // 2b. While open: switch accessibility + keyboard operation
  results.toggleA11y = await page.evaluate(() => {
    const t = document.getElementById('trailsToggle');
    return {
      role: t.getAttribute('role'),
      tabindex: t.getAttribute('tabindex'),
      ariaChecked: t.getAttribute('aria-checked'),
      label: t.getAttribute('aria-label'),
    };
  });
  await page.focus('#soundToggle');
  await page.keyboard.press('Space');
  await new Promise((r) => setTimeout(r, 500));
  results.soundKeyboardToggle = await page.evaluate(() => ({
    active: document.getElementById('soundToggle').classList.contains('active'),
    ariaChecked: document.getElementById('soundToggle').getAttribute('aria-checked'),
  }));

  await page.click('#panelToggle');
  await new Promise((r) => setTimeout(r, 500));
  results.afterSecondIconClick = await page.evaluate(() => ({
    opacity: getComputedStyle(document.querySelector('.settings')).opacity,
    panelInert: document.querySelector('.settings').inert,
  }));

  // 3. Open panel, change settings (sliders + toggles)
  await page.click('#panelToggle');
  await new Promise((r) => setTimeout(r, 400));
  await page.evaluate(() => {
    const set = (id, v) => { const s = document.getElementById(id); s.value = v; s.dispatchEvent(new Event('input')); };
    set('speedRange', '7');
    set('countRange', '1500');
    set('aberrationRange', '0.4');
    set('edgeGlowRange', '0.3');
    set('reverbMixRange', '0.5');
    document.getElementById('trailsToggle').click();
    document.getElementById('rearViewToggle').click();
    document.getElementById('layerToggle-cooling').click();
  });
  await new Promise((r) => setTimeout(r, 300));
  results.stored = await page.evaluate(() => localStorage.getItem('warp.settings.v2'));

  // 4. Reload -> everything restored
  await page.reload({ waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 800));
  results.afterReload = await getVals();

  // 5. Reset -> back to defaults, storage cleared.
  //    Use real gestures (not a synthetic .click() via evaluate): a real
  //    tap fires pointerdown first, which is how the audio-unlock path
  //    behaves for actual users.
  await page.click('#panelToggle');
  await new Promise((r) => setTimeout(r, 400));
  await page.click('#resetBtn');
  await new Promise((r) => setTimeout(r, 300));
  results.afterReset = await getVals();
  results.storedAfterReset = await page.evaluate(() => localStorage.getItem('warp.settings.v2'));

  // 6. Change again -> saved again (native input events bubble; mimic that)
  await page.evaluate(() => {
    const s = document.getElementById('speedRange');
    s.value = '9';
    s.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await new Promise((r) => setTimeout(r, 200));
  results.storedAfterChange = await page.evaluate(() => {
    try { return JSON.parse(localStorage.getItem('warp.settings.v2')).starfield.speed; } catch (e) { return null; }
  });

  // 7. Sound restore: enable sound (inits audio), reload -> toggle restored,
  //    first user gesture starts audio without errors
  await page.evaluate(() => {
    const t = document.getElementById('soundToggle');
    if (!t.classList.contains('active')) t.click(); // may already be on from 2b
  });
  await new Promise((r) => setTimeout(r, 400));
  results.soundOn = await page.evaluate(() => document.getElementById('soundToggle').classList.contains('active'));
  await page.reload({ waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 800));
  results.soundRestored = await page.evaluate(() => document.getElementById('soundToggle').classList.contains('active'));
  await page.mouse.click(640, 400); // first user gesture
  await new Promise((r) => setTimeout(r, 500));
  results.soundAfterGesture = await page.evaluate(() => document.getElementById('soundToggle').classList.contains('active'));

  // 8. iOS-style audio unlock: the context reports suspended even when
  //    created inside the first gesture - the restore path must resume() it
  //    within that same gesture.
  await page.reload({ waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 800));
  await page.evaluate(() => {
    const Orig = window.AudioContext;
    window.AudioContext = function (...args) {
      const ctx = new Orig(...args);
      window.__ac = ctx;
      const origResume = ctx.resume.bind(ctx);
      ctx.resume = function () { ctx.__resumeCalls = (ctx.__resumeCalls || 0) + 1; return origResume(); };
      // Simulate iOS Safari: reports suspended even when created inside a gesture.
      Object.defineProperty(ctx, 'state', { get: () => 'suspended' });
      return ctx;
    };
    window.AudioContext.prototype = Orig.prototype;
  });
  await page.mouse.click(640, 400); // first user gesture
  await new Promise((r) => setTimeout(r, 600));
  results.iosStyleUnlock = await page.evaluate(() => ({
    ctxCreated: !!window.__ac,
    resumeCalls: window.__ac ? window.__ac.__resumeCalls : 0,
    toggleOn: document.getElementById('soundToggle').classList.contains('active'),
  }));

  results.errors = errors;
  await browser.close();

  checkNoErrors(results.errors, 'settings');
  check(/^v\d+\.\d+\.\d+$/.test(results.versionTag), 'version tag is a semver release: ' + results.versionTag);
  check(results.initial.speed === '15' && results.initial.count === '800' && results.initial.sound === false, 'fresh profile starts at defaults with sound off');
  check(results.afterIconClick.ariaExpanded === 'true' && results.afterIconClick.panelInert === false, 'icon opens the panel and un-inerts it');
  check(results.toggleA11y.role === 'switch' && results.toggleA11y.tabindex === '0', 'toggles expose switch role and keyboard focus');
  check(results.soundKeyboardToggle.active && results.soundKeyboardToggle.ariaChecked === 'true', 'Space toggles sound via keyboard');
  check(results.afterSecondIconClick.panelInert === true, 'second icon click closes and re-inerts the panel');
  check(results.afterReload.speed === '7' && results.afterReload.count === '1500' && results.afterReload.aberr === '0.4' && results.afterReload.glow === '0.3' && results.afterReload.reverb === '0.5' && results.afterReload.trails === true && results.afterReload.rear === true && results.afterReload.cooling === true, 'changed settings are restored after reload');
  check(results.afterReset.speed === '15' && results.afterReset.count === '800' && results.afterReset.trails === false, 'reset restores defaults');
  check(results.storedAfterReset === null, 'reset clears stored settings');
  check(results.storedAfterChange === 9, 'settings are saved again after a change');
  check(results.soundOn === true && results.soundRestored === true && results.soundAfterGesture === true, 'sound on state persists across reload and gesture');
  check(results.iosStyleUnlock.ctxCreated && results.iosStyleUnlock.resumeCalls > 0 && results.iosStyleUnlock.toggleOn, 'iOS-style suspended context is resumed inside the first gesture');

  console.log(JSON.stringify(results, null, 2));
}

if (require.main === module) {
  main().catch((e) => { console.error('FATAL', e); process.exit(1); });
}

module.exports = { main };

/* Switches between the start screen, playing and reviewing, and copies games. */
'use strict';

const modes = { play, review };

function go(mode) {
  const before = document.body.dataset.mode;
  if (before === mode) return;
  modes[before]?.leave();
  document.body.dataset.mode = mode;
  for (const b of document.querySelectorAll('nav [data-go]')) b.setAttribute('aria-current', b.dataset.go === mode ? 'page' : 'false');
  modes[mode].enter();
}

for (const b of document.querySelectorAll('[data-go]')) b.onclick = () => go(b.dataset.go);
for (const el of document.querySelectorAll('.art')) el.innerHTML = pieceSvg(el.dataset.piece);

/** Put text on the clipboard. Returns whether that worked. */
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* not allowed here: try the old way */ }
  const box = Object.assign(document.createElement('textarea'), { value: text });
  document.body.append(box);
  box.select();
  const worked = document.execCommand('copy');
  box.remove();
  return worked;
}

$('copy-game').onclick = async e => {
  const button = e.currentTarget, label = 'Copy game (PGN)';
  button.textContent = await copyText(modes[document.body.dataset.mode].pgn()) ? 'Copied!' : 'Could not copy';
  setTimeout(() => { button.textContent = label; }, 1500);
};

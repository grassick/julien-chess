/* Switches between the start screen, playing and reviewing. */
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

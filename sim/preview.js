import { createBattle } from './battle.js';
import { createFixedClock } from './clock.js';
import { createUnits } from './units.js';
import { createResidentPopulation } from './population.js';
import { drawUnits } from '../render/units.js';
import { hydrateDistrict } from '../map/load.js';
import { UNIT_KIND, UNIT_STATE, COHORT } from '../config/balance.js';

const canvas = document.querySelector('#view');
const ctx = canvas.getContext('2d');
const status = document.querySelector('#status');
const toggle = document.querySelector('#toggle');
const reset = document.querySelector('#reset');
const clock = createFixedClock();
const mapImage = new Image();
let district, battle, running = false, speed = 1, lastFrame = 0;
let zoom = 1, offsetX = 0, offsetY = 0, worldWidth = 0, worldHeight = 0;

function makeBattle() {
  const population = createResidentPopulation(district, 1500, 20261211);
  const zombieCount = (district.entries ?? []).reduce((sum, entry) => sum + (entry.cells?.length ?? 1), 0);
  const units = createUnits(population.units.count + zombieCount);
  for (const field of ['x','y','prevX','prevY','state','kind','cohort','speed','hp','timer','dirX','dirY','stuckTicks','group']) {
    units[field].set(population.units[field], 0);
  }
  let index = population.units.count;
  for (const entry of district.entries ?? []) {
    for (const point of entry.cells ?? [entry]) {
      units.x[index] = point.x + 0.5;
      units.y[index] = point.y + 0.5;
      units.state[index] = UNIT_STATE.ZOMBIE;
      units.kind[index] = UNIT_KIND.NORMAL;
      units.cohort[index] = COHORT.WAVE;
      units.hp[index] = 10;
      index++;
    }
  }
  units.prevX.set(units.x);
  units.prevY.set(units.y);
  battle = createBattle(district, { units }, 20261211);
  clock.reset();
  updateStatus();
  draw();
}

function updateStatus() {
  if (!battle) return;
  let residents = 0, zombies = 0, moved = 0;
  for (let i = 0; i < battle.units.count; i++) {
    if (battle.units.state[i] === UNIT_STATE.ZOMBIE) zombies++;
    else if (battle.units.state[i] <= UNIT_STATE.BITTEN) residents++;
    if (Math.abs(battle.units.x[i] - battle.units.prevX[i]) +
        Math.abs(battle.units.y[i] - battle.units.prevY[i]) > 0.001) moved++;
  }
  status.textContent = `Время: ${battle.timeSeconds.toFixed(1)} с · Жители: ${residents} · Зомби: ${zombies} · Движутся сейчас: ${moved} · Въезды: ${battle.movement.gateCount}`;
}

function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const width = innerWidth, height = innerHeight;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (district) {
    zoom = Math.min(width / worldWidth, height / worldHeight) * 0.96;
    offsetX = (width - worldWidth * zoom) / 2;
    offsetY = (height - worldHeight * zoom) / 2;
    draw();
  }
}

function draw() {
  if (!district || !mapImage.complete || !mapImage.naturalWidth) return;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#171c22';
  ctx.fillRect(0, 0, innerWidth, innerHeight);
  ctx.drawImage(mapImage, offsetX, offsetY, worldWidth * zoom, worldHeight * zoom);
  if (battle) {
    drawUnits(ctx, battle.units, {
      x: -offsetX / zoom,
      y: -offsetY / zoom,
      zoom
    }, {
      cellPixels: 8,
      paddingCells: district.visualPaddingCells ?? 0,
      interpolation: 1
    });
  }
}

function frame(now) {
  const delta = lastFrame ? Math.min(100, now - lastFrame) : 0;
  lastFrame = now;
  if (running && battle) {
    clock.advance(delta * speed, () => battle.step());
    draw();
    if (Math.floor(battle.tick) % 10 === 0) updateStatus();
  }
  requestAnimationFrame(frame);
}

toggle.addEventListener('click', () => {
  running = !running;
  toggle.textContent = running ? 'Ⅱ Пауза' : '▶ Продолжить';
  toggle.classList.toggle('active', running);
  lastFrame = 0;
});
reset.addEventListener('click', () => {
  running = false;
  toggle.textContent = '▶ Начать';
  toggle.classList.remove('active');
  makeBattle();
});
for (const button of document.querySelectorAll('[data-speed]')) {
  button.addEventListener('click', () => {
    speed = Number(button.dataset.speed);
    for (const item of document.querySelectorAll('[data-speed]')) item.classList.toggle('active', item === button);
  });
}
addEventListener('resize', resize);

try {
  const response = await fetch('./map/data/district-1.json');
  if (!response.ok) throw new Error('Не удалось загрузить map/data/district-1.json');
  district = hydrateDistrict(await response.json());
  worldWidth = (district.width + 2 * (district.visualPaddingCells ?? 0)) * 8;
  worldHeight = (district.height + 2 * (district.visualPaddingCells ?? 0)) * 8;
  mapImage.src = './map/previews/district-1.png';
  await new Promise((resolve, reject) => {
    mapImage.onload = resolve;
    mapImage.onerror = () => reject(new Error('Не удалось загрузить PNG-превью района'));
  });
  resize();
  makeBattle();
  status.textContent += ' · Тестовый запуск: зомби поставлены на въездах (не игровой очаг)';
  requestAnimationFrame(frame);
} catch (error) {
  status.textContent = error.message;
  toggle.disabled = true;
  reset.disabled = true;
}

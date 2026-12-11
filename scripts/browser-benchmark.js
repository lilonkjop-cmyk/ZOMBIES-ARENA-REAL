import { createUnits } from '../sim/units.js';
import { createBattle } from '../sim/battle.js';
import { createNavField, rebuildNavField } from '../sim/nav.js';

const button = document.querySelector('#run');
const output = document.querySelector('#result');
const format = value => `${value.toFixed(2)} мс`;
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
};

button.addEventListener('click', () => {
  button.disabled = true;
  output.textContent = 'Подготовка 6 000 единиц…';
  requestAnimationFrame(() => {
    try {
      const width = 512;
      const height = 512;
      const blocked = new Uint8Array(width * height);
      const units = createUnits(6000);
      for (let i = 0; i < units.count; i++) {
        units.x[i] = (i * 37) % width;
        units.y[i] = (i * 71) % height;
      }
      const battle = createBattle({ width, height, blocked }, { units }, 20261211);
      const samples = [];
      for (let i = 0; i < 220; i++) {
        const start = performance.now();
        battle.step();
        const elapsed = performance.now() - start;
        if (i >= 20) samples.push(elapsed);
      }
      const nav = createNavField(width, height);
      const navStart = performance.now();
      rebuildNavField(nav, blocked, width - 1, height - 1);
      const navMs = performance.now() - navStart;
      const median = percentile(samples, 0.5);
      const p95 = percentile(samples, 0.95);
      const passed = p95 <= 12;
      output.textContent = [
        'РЕЗУЛЬТАТ',
        `Устройство: ${navigator.userAgent}`,
        `Единиц: ${units.count}`,
        `Тик — медиана: ${format(median)}`,
        `Тик — P95: ${format(p95)}`,
        `Поле пути 512×512: ${format(navMs)}`,
        `Бюджет тика ≤ 12 мс: ${passed ? 'ПРОЙДЕН' : 'НЕ ПРОЙДЕН'}`,
        '',
        'Это измерение относится только к прототипу симуляции, без рендера и игровых систем следующих этапов.'
      ].join('\n');
    } catch (error) {
      output.textContent = `Ошибка теста: ${error.stack ?? error}`;
    } finally {
      button.disabled = false;
    }
  });
});

import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import * as XLSX from 'xlsx';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const outputDir = path.resolve('test-results');
await mkdir(outputDir, { recursive: true });

let previewServer;
const baseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:4179/';

async function waitForPreview(url) {
  const started = Date.now();
  while (Date.now() - started < 30000) {
    if (previewServer?.exitCode !== null && previewServer?.exitCode !== undefined) {
      throw new Error('Vite preview завершился с кодом ' + previewServer.exitCode);
    }
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Preview ещё запускается.
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error('Vite preview не запустился за 30 секунд.');
}

if (!process.env.E2E_BASE_URL) {
  previewServer = spawn(process.execPath, [
    path.resolve('node_modules/vite/bin/vite.js'),
    'preview', '--host', '127.0.0.1', '--port', '4179', '--strictPort',
  ], { stdio: 'ignore' });
  await waitForPreview(baseURL);
}

const browser = await chromium.launch({
  headless: true,
  args: ['--enable-webgl', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
const errors = [];
let stage = 'startup';
page.on('console', (message) => {
  if (message.type() === 'error') errors.push({ type: 'console.error', stage, text: message.text(), location: message.location() });
});
page.on('pageerror', (error) => errors.push({ type: 'pageerror', stage, text: error.message }));

try {
  await page.goto(baseURL, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: /WMS.*Адресный склад/ }).waitFor();
  const initialCountText = await page.locator('.app__source').innerText();
  const initialCount = Number(/позиций: (\d+)/.exec(initialCountText)?.[1]);
  if (!Number.isFinite(initialCount)) throw new Error('Не удалось определить исходное число позиций: ' + initialCountText);

  const initialCanvas = page.locator('canvas').first();
  await initialCanvas.waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(outputDir, '00-warehouse-initial.png'), fullPage: true });

  stage = 'switch-to-operations';
  await page.getByRole('button', { name: 'Операции' }).click();
  await page.getByText('Журнал операций', { exact: false }).waitFor();
  const operator = page.locator('label').filter({ hasText: 'Оператор' }).locator('input');
  await operator.fill('Автотест Playwright');

  await page.getByLabel('Товар (название или штрихкод)').fill('E2E тестовый модуль');
  await page.getByLabel('Целевая ячейка').fill('14-A-01');
  await page.getByLabel('Количество', { exact: true }).fill('3');
  await page.getByLabel('Накладная №').fill('E2E-0001');
  await page.getByRole('button', { name: 'Принять на склад' }).click();
  await page.getByText(/Принято:.*E2E тестовый модуль/).waitFor();
  await page.locator('.op-journal').getByText('E2E тестовый модуль').waitFor();
  await page.screenshot({ path: path.join(outputDir, '01-operation-completed.png'), fullPage: true });

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: /Скачать обновлённый sklad\.xlsx/ }).click();
  const download = await downloadPromise;
  const exportedPath = path.join(outputDir, 'sklad-e2e-export.xlsx');
  await download.saveAs(exportedPath);

  const workbook = XLSX.read(await readFile(exportedPath), { type: 'buffer' });
  if (!workbook.SheetNames.includes('Sklad')) throw new Error('В экспорте отсутствует Sklad.');
  if (!workbook.SheetNames.includes('Журнал_операций')) throw new Error('В экспорте отсутствует журнал операций.');
  if (!workbook.SheetNames.includes('WMS_META')) throw new Error('В экспорте отсутствует WMS_META.');
  const meta = XLSX.utils.sheet_to_json(workbook.Sheets.WMS_META, { header: 1, defval: null });
  if (meta[0]?.[0] !== 'WMS_EXPORT_V2' || !meta[0]?.[1] || meta.length !== 2) throw new Error('Встроенная история экспорта или fingerprint некорректны.');

  stage = 'reimport';
  await page.locator('input[type=file]').setInputFiles(exportedPath);
  await page.getByText(/Загружен «sklad-e2e-export\.xlsx»/).waitFor();
  const importedCountText = await page.locator('.app__source').innerText();
  const importedCount = Number(/позиций: (\d+)/.exec(importedCountText)?.[1]);
  if (importedCount !== initialCount + 1) {
    throw new Error('После round-trip ожидалось ' + (initialCount + 1) + ' позиций, получено ' + importedCount + ': ' + importedCountText);
  }

  const journal = page.locator('.op-journal');
  await journal.getByText('E2E тестовый модуль').waitFor();
  await journal.getByText('Автотест Playwright').waitFor();
  await page.screenshot({ path: path.join(outputDir, '02-reimported-history.png'), fullPage: true });

  stage = 'reject-incompatible-workbook';
  const incompatible = XLSX.read(await readFile(exportedPath), { type: 'buffer' });
  delete incompatible.Sheets.WMS_META;
  delete incompatible.Sheets['Журнал_операций'];
  incompatible.SheetNames = incompatible.SheetNames.filter((name) => name !== 'WMS_META' && name !== 'Журнал_операций');
  incompatible.Sheets.Sklad.A1 = { t: 's', v: 'ДРУГАЯ ИСХОДНАЯ КНИГА' };
  const incompatiblePath = path.join(outputDir, 'sklad-incompatible.xlsx');
  await writeFile(incompatiblePath, XLSX.write(incompatible, { type: 'buffer', bookType: 'xlsx' }));
  await page.locator('input[type=file]').setInputFiles(incompatiblePath);
  await page.getByRole('alert').getByText(/не совпадает с исходной книгой журнала/i).waitFor();
  await page.getByRole('button', { name: 'Подтвердить привязку журнала' }).waitFor();
  const afterRejectedText = await page.locator('.app__source').innerText();
  const afterRejectedCount = Number(/позиций: (\d+)/.exec(afterRejectedText)?.[1]);
  if (afterRejectedCount !== initialCount + 1) throw new Error('Несовместимая книга была загружена: ' + afterRejectedText);
  await page.screenshot({ path: path.join(outputDir, '03-incompatible-book-blocked.png'), fullPage: true });

  stage = 'equipment-register';
  await page.getByRole('button', { name: 'Оборудование', exact: true }).click();
  await page.getByRole('heading', { name: 'Новое устройство' }).waitFor();
  await page.getByLabel('Наименование *').fill('E2E маршрутизатор');
  await page.getByLabel('Производитель').fill('Eltex');
  await page.getByLabel('Модель').fill('ESR-1000');
  await page.getByLabel('Серийный номер').fill('E2E-SN-0001');
  await page.getByLabel('Состояние').selectOption('working');
  await page.getByLabel('Ячейка хранения').selectOption('14-A-01');
  await page.getByLabel('Примечание').fill('Проверка реестра оборудования');
  await page.getByRole('button', { name: 'Добавить устройство' }).click();
  const equipmentCard = page.locator('.equipment-card').filter({ hasText: 'E2E маршрутизатор' });
  await equipmentCard.waitFor();
  await equipmentCard.getByText('E2E-SN-0001').waitFor();
  await equipmentCard.getByText('Eltex · ESR-1000').waitFor();
  await page.screenshot({ path: path.join(outputDir, '05-equipment-register.png'), fullPage: true });

  await page.getByLabel('Наименование *').fill('Дубликат устройства');
  await page.getByLabel('Серийный номер').fill('e2e-sn-0001');
  await page.getByRole('button', { name: 'Добавить устройство' }).click();
  await page.getByRole('status').getByText(/серийным номером уже есть/i).waitFor();
  if (await page.locator('.equipment-card').count() !== 1) throw new Error('Реестр допустил дублирующий серийный номер.');

  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Оборудование', exact: true }).click();
  await page.locator('.equipment-card').filter({ hasText: 'E2E маршрутизатор' }).waitFor();
  await page.locator('.equipment-card').getByText('E2E-SN-0001').waitFor();

  const stockRows = XLSX.utils.sheet_to_json(workbook.Sheets.Sklad, { header: 1, defval: null });
  if (!JSON.stringify(stockRows).includes('E2E тестовый модуль')) {
    throw new Error('Новая позиция не попала в исходную сетку Excel.');
  }

  stage = 'switch-to-warehouse';
  await page.getByRole('button', { name: 'Склад', exact: true }).click();
  const canvas = page.locator('canvas').first();
  await canvas.waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForTimeout(1500);
  const canvasInfo = await canvas.evaluate((el) => ({
    width: el.width,
    height: el.height,
    clientWidth: el.clientWidth,
    clientHeight: el.clientHeight,
  }));
  if (canvasInfo.width < 100 || canvasInfo.height < 100 || canvasInfo.clientWidth < 100 || canvasInfo.clientHeight < 100) {
    throw new Error('3D canvas has invalid dimensions: ' + JSON.stringify(canvasInfo));
  }
  await page.screenshot({ path: path.join(outputDir, '04-warehouse-3d.png'), fullPage: true });

  if (errors.length) throw new Error('Browser errors detected:\n' + JSON.stringify(errors, null, 2));

  console.log(JSON.stringify({
    result: 'PASS',
    initialPositions: initialCount,
    reimportedPositions: importedCount,
    exportedFile: exportedPath,
    sheets: workbook.SheetNames,
    embeddedHistoryRows: meta.length - 1,
    canvas: canvasInfo,
    browserErrors: errors,
    screenshots: [
      'test-results/00-warehouse-initial.png',
      'test-results/01-operation-completed.png',
      'test-results/02-reimported-history.png',
      'test-results/03-incompatible-book-blocked.png',
      'test-results/05-equipment-register.png',
      'test-results/04-warehouse-3d.png',
    ],
  }, null, 2));
} catch (error) {
  await page.screenshot({ path: path.join(outputDir, 'failure.png'), fullPage: true }).catch(() => {});
  console.error(error);
  if (errors.length) console.error('Browser errors:', errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  previewServer?.kill();
}

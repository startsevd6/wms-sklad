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

const DEVICE_NAME = 'E2E маршрутизатор';
const DEVICE_SN = 'E2E-SN-0001';
const ITEM_NAME = 'E2E тестовый модуль';

const equipmentCard = () => page.locator('.equipment-card').filter({ hasText: DEVICE_NAME });
const deviceCheckbox = (scope) => scope.locator('.op-device').filter({ hasText: DEVICE_SN }).locator('input[type=checkbox]');

async function openEquipmentTab() {
  await page.getByRole('button', { name: 'Оборудование', exact: true }).click();
  await equipmentCard().waitFor();
}

async function openOperations() {
  await page.getByRole('button', { name: 'Операции' }).click();
  await page.getByText('Журнал операций', { exact: false }).waitFor();
}

async function exportWorkbook(filename) {
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: /Скачать обновлённый sklad\.xlsx/ }).click();
  const download = await downloadPromise;
  const exportedPath = path.join(outputDir, filename);
  await download.saveAs(exportedPath);
  return { exportedPath, workbook: XLSX.read(await readFile(exportedPath), { type: 'buffer' }) };
}

function sheetRows(workbook, name) {
  if (!workbook.SheetNames.includes(name)) throw new Error(`В экспорте отсутствует лист ${name}.`);
  return XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: null });
}

async function reimport(exportedPath, label) {
  await page.locator('input[type=file]').setInputFiles(exportedPath);
  await page.getByText(new RegExp(`Загружен «${label}»`)).waitFor();
  const text = await page.locator('.app__source').innerText();
  return Number(/позиций: (\d+)/.exec(text)?.[1]);
}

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

  stage = 'receive';
  await openOperations();
  const operator = page.locator('label').filter({ hasText: 'Оператор' }).locator('input');
  await operator.fill('Автотест Playwright');
  await page.getByLabel('Товар (название или штрихкод)').fill(ITEM_NAME);
  await page.getByLabel('Целевая ячейка').fill('14-A-01');
  await page.getByLabel('Количество', { exact: true }).fill('3');
  await page.getByLabel('Накладная №').fill('E2E-0001');
  await page.getByRole('button', { name: 'Принять на склад' }).click();
  await page.getByText(new RegExp(`Принято:.*${ITEM_NAME}`)).waitFor();
  await page.locator('.op-journal').getByText(ITEM_NAME).waitFor();
  await page.screenshot({ path: path.join(outputDir, '01-operation-completed.png'), fullPage: true });

  // Первый экспорт: реестр оборудования ещё пуст → лист WMS_EQUIPMENT только с заголовком.
  stage = 'export-empty-registry';
  const first = await exportWorkbook('sklad-e2e-export.xlsx');
  const meta1 = sheetRows(first.workbook, 'WMS_META');
  if (meta1[0]?.[0] !== 'WMS_EXPORT_V2' || !meta1[0]?.[1] || meta1.length !== 2) {
    throw new Error('WMS_META: ожидался заголовок V2 + 1 событие (приёмка).');
  }
  const eq1 = sheetRows(first.workbook, 'WMS_EQUIPMENT');
  if (eq1[0]?.[0] !== 'WMS_EQUIPMENT_V1' || eq1[0]?.[1] !== meta1[0][1] || eq1.length !== 1) {
    throw new Error('WMS_EQUIPMENT пустого реестра должен содержать только заголовок с fingerprint.');
  }

  stage = 'reimport-bake-stock';
  const importedCount = await reimport(first.exportedPath, 'sklad-e2e-export\\.xlsx');
  if (importedCount !== initialCount + 1) {
    throw new Error('После round-trip ожидалось ' + (initialCount + 1) + ' позиций, получено ' + importedCount);
  }

  // Регистрация устройства: ячейка 14-A-01 теперь есть в книге (остаток зашит экспортом).
  stage = 'equipment-register';
  await page.getByRole('button', { name: 'Оборудование', exact: true }).click();
  await page.getByRole('heading', { name: 'Новое устройство' }).waitFor();
  await page.getByLabel('Наименование *').fill(DEVICE_NAME);
  await page.getByLabel('Производитель').fill('Eltex');
  await page.getByLabel('Модель').fill('ESR-1000');
  await page.getByLabel('Серийный номер').fill(DEVICE_SN);
  await page.getByLabel('Состояние').selectOption('working');
  await page.getByLabel('Ячейка хранения').selectOption('14-A-01');
  await page.getByLabel('Примечание').fill('Проверка реестра оборудования');
  await page.getByRole('button', { name: 'Добавить устройство' }).click();
  await equipmentCard().waitFor();
  await equipmentCard().getByText(DEVICE_SN).waitFor();
  await equipmentCard().getByText('Eltex · ESR-1000').waitFor();
  await page.screenshot({ path: path.join(outputDir, '05-equipment-register.png'), fullPage: true });

  await page.getByLabel('Наименование *').fill('Дубликат устройства');
  await page.getByLabel('Серийный номер').fill('e2e-sn-0001');
  await page.getByRole('button', { name: 'Добавить устройство' }).click();
  await page.getByRole('status').getByText(/серийным номером уже есть/i).waitFor();
  if (await page.locator('.equipment-card').count() !== 1) throw new Error('Реестр допустил дублирующий серийный номер.');

  stage = 'equipment-move';
  await openOperations();
  await page.getByRole('button', { name: 'Перемещение', exact: true }).click();
  await page.getByLabel('Исходная ячейка').fill('14-A-01');
  await page.getByLabel('Целевая ячейка').fill('14-A-02');
  // Полное перемещение (3 из 3): устройство предвыбрано автоматически.
  const moveCheckbox = deviceCheckbox(page.locator('.op-form'));
  await moveCheckbox.waitFor();
  if (!(await moveCheckbox.isChecked())) throw new Error('При полном перемещении устройство не предвыбрано.');
  await page.getByRole('button', { name: 'Переместить' }).click();
  await page.locator('.op-journal').getByText(/устройств: 1/).waitFor();

  await openEquipmentTab();
  await equipmentCard().getByText('14-A-02', { exact: true }).waitFor();
  await equipmentCard().locator('summary').click();
  await equipmentCard().getByText('14-A-01 → 14-A-02').waitFor();
  await equipmentCard().getByText('Перемещение', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(outputDir, '06-equipment-moved.png'), fullPage: true });

  stage = 'equipment-issue';
  await openOperations();
  await page.getByRole('button', { name: 'Выдача', exact: true }).click();
  await page.getByLabel('Получатель / участок').fill('Участок E2E');
  await page.getByPlaceholder('Название или штрихкод').fill(ITEM_NAME);
  await page.locator('.op-line input[inputmode="decimal"]').fill('1');
  await page.getByRole('button', { name: 'Сформировать отбор' }).click();
  // Частичный отбор (1 из 3): оператор выбирает серийный номер вручную.
  const issueCheckbox = deviceCheckbox(page.locator('.op-device-row'));
  await issueCheckbox.waitFor();
  if (await issueCheckbox.isChecked()) throw new Error('При частичном отборе устройство не должно предвыбираться.');
  await issueCheckbox.check();
  await page.getByRole('button', { name: 'Отобрано', exact: true }).click();
  await page.getByText('✓ выдано').waitFor();

  await openEquipmentTab();
  await equipmentCard().getByText('Выдано / в эксплуатации', { exact: true }).waitFor();
  await equipmentCard().getByText('Участок E2E').first().waitFor();
  await page.screenshot({ path: path.join(outputDir, '07-equipment-issued.png'), fullPage: true });

  stage = 'equipment-undo';
  await openOperations();
  await page.getByRole('button', { name: 'Отменить последнее' }).click();
  await page.getByText(/Отменено: Выдача/).waitFor();
  await openEquipmentTab();
  await equipmentCard().getByText('Исправно', { exact: true }).waitFor();
  await equipmentCard().getByText('14-A-02', { exact: true }).waitFor();
  await equipmentCard().locator('summary').click();
  await equipmentCard().getByText('Отмена операции').first().waitFor();

  stage = 'equipment-writeoff';
  await openOperations();
  await page.getByRole('button', { name: 'Списание', exact: true }).click();
  await page.locator('.op-form').getByRole('textbox', { name: /Ячейка/ }).fill('14-A-02');
  await page.getByLabel('Сколько списать').fill('1');
  await page.getByLabel('Причина (обязательно)').fill('E2E: списание устройства');
  const writeOffCheckbox = deviceCheckbox(page.locator('.op-form'));
  await writeOffCheckbox.waitFor();
  await writeOffCheckbox.check();
  await page.getByRole('button', { name: 'Списать', exact: true }).click();
  await page.locator('.op-journal').getByText(/\(Списание\) · устройств: 1/).waitFor();

  await openEquipmentTab();
  await equipmentCard().getByText('Списано', { exact: true }).waitFor();
  await equipmentCard().getByText(/История изменений \(5\)/).waitFor();
  await page.screenshot({ path: path.join(outputDir, '08-equipment-writeoff.png'), fullPage: true });

  stage = 'export-final';
  await openOperations();
  const second = await exportWorkbook('sklad-e2e-export-final.xlsx');
  const meta2 = sheetRows(second.workbook, 'WMS_META');
  if (meta2.length !== 4) throw new Error('WMS_META финального экспорта: ожидалось 3 события (приёмка, перемещение, списание).');
  const eqRows2 = sheetRows(second.workbook, 'WMS_EQUIPMENT');
  if (eqRows2.length !== 2) throw new Error('WMS_EQUIPMENT финального экспорта должен содержать одну карточку.');
  const finalDevice = JSON.parse(eqRows2[1][0]);
  if (finalDevice.state !== 'written_off' || finalDevice.address !== null || finalDevice.history?.length !== 5) {
    throw new Error('Финальная карточка устройства должна быть списана и содержать 5 записей истории.');
  }
  if (eqRows2[0][1] !== meta2[0][1]) throw new Error('Fingerprint реестра оборудования не совпадает с fingerprint журнала.');

  stage = 'reimport-final';
  const finalCount = await reimport(second.exportedPath, 'sklad-e2e-export-final\\.xlsx');
  if (finalCount !== initialCount + 1) throw new Error('После финального round-trip число позиций изменилось: ' + finalCount);
  const journal = page.locator('.op-journal');
  await journal.getByText(ITEM_NAME).first().waitFor();
  await journal.getByText('Автотест Playwright').first().waitFor();
  await page.screenshot({ path: path.join(outputDir, '02-reimported-history.png'), fullPage: true });

  await openEquipmentTab();
  await equipmentCard().getByText('Списано', { exact: true }).waitFor();
  await equipmentCard().locator('summary').click();
  await equipmentCard().getByText('Списание', { exact: true }).waitFor();
  await equipmentCard().getByText('Выдача', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(outputDir, '09-equipment-restored.png'), fullPage: true });

  stage = 'reject-incompatible-workbook';
  const incompatible = XLSX.read(await readFile(second.exportedPath), { type: 'buffer' });
  for (const name of ['WMS_META', 'Журнал_операций', 'WMS_EQUIPMENT']) {
    delete incompatible.Sheets[name];
    incompatible.SheetNames = incompatible.SheetNames.filter((sheet) => sheet !== name);
  }
  incompatible.Sheets.Sklad.A1 = { t: 's', v: 'ДРУГАЯ ИСХОДНАЯ КНИГА' };
  const incompatiblePath = path.join(outputDir, 'sklad-incompatible.xlsx');
  await writeFile(incompatiblePath, XLSX.write(incompatible, { type: 'buffer', bookType: 'xlsx' }));
  await page.locator('input[type=file]').setInputFiles(incompatiblePath);
  await page.getByRole('alert').getByText(/не совпадает с исходной книгой журнала/i).waitFor();
  await openOperations();
  await page.getByRole('button', { name: 'Подтвердить привязку журнала' }).waitFor();
  const afterRejectedText = await page.locator('.app__source').innerText();
  const afterRejectedCount = Number(/позиций: (\d+)/.exec(afterRejectedText)?.[1]);
  if (afterRejectedCount !== initialCount + 1) throw new Error('Несовместимая книга была загружена: ' + afterRejectedText);
  await page.screenshot({ path: path.join(outputDir, '03-incompatible-book-blocked.png'), fullPage: true });

  stage = 'reload-persistence';
  await page.reload({ waitUntil: 'networkidle' });
  await openEquipmentTab();
  await equipmentCard().getByText(DEVICE_SN).waitFor();
  await equipmentCard().getByText('Списано', { exact: true }).waitFor();
  await equipmentCard().getByText(/История изменений \(5\)/).waitFor();

  const stockRows = sheetRows(second.workbook, 'Sklad');
  if (!JSON.stringify(stockRows).includes(ITEM_NAME)) {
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
    finalPositions: finalCount,
    exportedFile: first.exportedPath,
    finalExportedFile: second.exportedPath,
    sheets: second.workbook.SheetNames,
    embeddedHistoryRows: meta2.length - 1,
    equipmentHistoryRows: finalDevice.history.length,
    deviceFinalState: finalDevice.state,
    canvas: canvasInfo,
    browserErrors: errors,
    screenshots: [
      'test-results/00-warehouse-initial.png',
      'test-results/01-operation-completed.png',
      'test-results/05-equipment-register.png',
      'test-results/06-equipment-moved.png',
      'test-results/07-equipment-issued.png',
      'test-results/08-equipment-writeoff.png',
      'test-results/02-reimported-history.png',
      'test-results/09-equipment-restored.png',
      'test-results/03-incompatible-book-blocked.png',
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

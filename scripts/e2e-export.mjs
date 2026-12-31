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
const ITEM_NAME = 'E2E Router+PoE ёлочный модуль';
const ITEM_NAME_PATTERN = ITEM_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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

async function assertNoPageOverflow(width, height) {
  await page.setViewportSize({ width, height });
  const tabs = ['Склад', 'Оборудование', 'Операции', 'Аналитика и размещение', /^Отчёт качества данных/];
  for (const name of tabs) {
    await page.getByRole('button', { name, exact: typeof name === 'string' }).click();
    const sizes = await page.evaluate(() => ({
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      offenders: [...document.querySelectorAll('body *')]
        .map((element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            tag: element.tagName.toLowerCase(),
            className: typeof element.className === 'string' ? element.className : '',
            right: Math.round(rect.right),
            width: Math.round(rect.width),
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
            overflowX: style.overflowX,
          };
        })
        .filter((element) => element.right > window.innerWidth + 1)
        .slice(0, 12),
    }));
    if (sizes.document > width || sizes.body > width) {
      throw new Error(`Горизонтальное переполнение на ${width}×${height} во вкладке ${String(name)}: ${JSON.stringify(sizes)}`);
    }
    if (name === 'Операции') {
      for (const mode of ['Приёмка', 'Перемещение', 'Выдача', 'Списание', 'Инвентаризация']) {
        await page.getByRole('button', { name: mode, exact: true }).click();
        const modeSizes = await page.evaluate(() => ({
          document: document.documentElement.scrollWidth,
          body: document.body.scrollWidth,
        }));
        if (modeSizes.document > width || modeSizes.body > width) {
          throw new Error(`Горизонтальное переполнение на ${width}×${height} в режиме «${mode}»: ${JSON.stringify(modeSizes)}`);
        }
      }
    }
  }
}

async function exportWorkbook(filename) {
  const downloadPromise = page.waitForEvent('download');
  let downloadCount = 0;
  const countDownload = () => { downloadCount++; };
  page.on('download', countDownload);
  await page.getByRole('button', { name: /Скачать обновлённый sklad\.xlsx/ }).dblclick();
  const download = await downloadPromise;
  await page.waitForTimeout(450);
  page.off('download', countDownload);
  if (downloadCount !== 1) throw new Error(`Повторный клик создал ${downloadCount} экспортов вместо одного.`);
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
  await page.locator('input[type=file]').setInputFiles(exportedPath);
  await page.getByText(new RegExp(`Загружен «${label}»`)).waitFor();
  const text = await page.locator('.app__source').innerText();
  return Number(/позиций: (\d+)/.exec(text)?.[1]);
}

async function writeWorkbookCopy(sourcePath, filename, mutate) {
  const workbook = XLSX.read(await readFile(sourcePath), { type: 'buffer' });
  mutate(workbook);
  const outputPath = path.join(outputDir, filename);
  await writeFile(outputPath, XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
  return outputPath;
}

async function rejectImportWithoutStateChange(filePath, expectedError, expectedCount) {
  await page.locator('input[type=file]').setInputFiles(filePath);
  await page.getByRole('alert').getByText(expectedError).waitFor();
  const sourceText = await page.locator('.app__source').innerText();
  const count = Number(/позиций: (\d+)/.exec(sourceText)?.[1]);
  if (count !== expectedCount) throw new Error('Отклонённая книга частично изменила остатки: ' + sourceText);
  await openOperations();
  await page.locator('.op-journal').getByText(ITEM_NAME).first().waitFor();
  await openEquipmentTab();
  await equipmentCard().getByText(DEVICE_SN).waitFor();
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

  stage = 'responsive-page-overflow';
  await assertNoPageOverflow(390, 844);
  await assertNoPageOverflow(1440, 900);
  await page.getByRole('button', { name: 'Склад', exact: true }).click();

  stage = 'rack-grid-keyboard-navigation';
  const rackGrid = page.getByRole('group', { name: /Фасад стеллажа/ });
  await rackGrid.focus();
  await rackGrid.press('ArrowRight');
  if (await rackGrid.getAttribute('aria-activedescendant') !== 'rack-cell-01-A-02') {
    throw new Error('ArrowRight не обновил aria-activedescendant сетки стеллажа на ячейку 01-A-02.');
  }
  await rackGrid.press('ArrowDown');
  if (await rackGrid.getAttribute('aria-activedescendant') !== 'rack-cell-01-B-02') {
    throw new Error('ArrowDown не обновил aria-activedescendant сетки стеллажа на ячейку 01-B-02.');
  }

  stage = 'receive';
  await openOperations();
  await page.getByText('Операций пока нет.', { exact: true }).waitFor();
  const operator = page.locator('label').filter({ hasText: 'Оператор' }).locator('input');
  await operator.fill('Автотест Playwright');
  await page.getByLabel('Товар (название или штрихкод)').fill(ITEM_NAME);
  await page.getByLabel('Целевая ячейка').fill('14-A-01');
  await page.getByLabel('Количество', { exact: true }).fill('3');
  await page.getByLabel('Накладная №').fill('E2E-0001');
  await page.getByRole('button', { name: 'Принять на склад' }).dblclick();
  await page.getByText(new RegExp(`Принято:.*${ITEM_NAME_PATTERN}`)).waitFor();
  await page.locator('.op-journal').getByText(ITEM_NAME).waitFor();
  stage = 'journal-filter-empty-state';
  await page.locator('.op-filters select').selectOption('MOVE');
  await page.getByText('По заданным условиям операций нет.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Сбросить', exact: true }).click();
  await page.locator('.op-journal').getByText(ITEM_NAME).waitFor();
  stage = 'search-fuzzy-and-yo-normalization';
  const search = page.getByRole('combobox', { name: 'Поиск по складу' });
  await search.fill('E2E елочный модуль');
  await page.getByRole('option').getByText(ITEM_NAME).waitFor();
  await search.fill('E2E елчный модул');
  await page.getByRole('option').getByText(ITEM_NAME).waitFor();
  stage = 'search-poe-in-plus-named-position';
  await search.fill('poe');
  const poeResult = page.getByRole('option').filter({ hasText: ITEM_NAME });
  await poeResult.waitFor();
  if (!(await poeResult.innerText()).includes('+PoE')) {
    throw new Error('Поиск poe не показал позицию с исходным знаком +: ' + await poeResult.innerText());
  }
  await search.fill('');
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
  const issueItem1 = page.getByLabel('Наименование или штрихкод, строка 1');
  const issueQuantity1 = page.getByLabel('Количество, строка 1');
  await issueItem1.waitFor();
  await issueQuantity1.waitFor();
  await page.getByRole('button', { name: '+ Добавить строку' }).click();
  await page.getByLabel('Наименование или штрихкод, строка 2').waitFor();
  await page.getByLabel('Количество, строка 2').waitFor();
  await page.getByRole('button', { name: 'Убрать строку 2' }).click();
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

  stage = 'reject-corrupted-wms-meta-atomically';
  const brokenMetaPath = await writeWorkbookCopy(second.exportedPath, 'sklad-broken-meta.xlsx', (workbook) => {
    workbook.Sheets.WMS_META.A2 = { t: 's', v: '{broken json' };
  });
  await rejectImportWithoutStateChange(brokenMetaPath, /Не удалось прочитать историю WMS_META/, initialCount + 1);

  stage = 'reject-corrupted-wms-equipment-atomically';
  const brokenEquipmentPath = await writeWorkbookCopy(second.exportedPath, 'sklad-broken-equipment.xlsx', (workbook) => {
    workbook.Sheets.WMS_EQUIPMENT.A2 = { t: 's', v: '{broken json' };
  });
  await rejectImportWithoutStateChange(brokenEquipmentPath, /Не удалось прочитать реестр оборудования WMS_EQUIPMENT/, initialCount + 1);

  stage = 'out-of-grid-equipment-card-locate';
  const outOfGridPath = await writeWorkbookCopy(second.exportedPath, 'sklad-out-of-grid-equipment.xlsx', (workbook) => {
    const sheet = workbook.Sheets.WMS_EQUIPMENT;
    const device = JSON.parse(sheet.A2.v);
    device.address = '99-Z-99';
    device.updatedAt += 1;
    sheet.A2 = { t: 's', v: JSON.stringify(device) };
  });
  await page.locator('input[type=file]').setInputFiles(outOfGridPath);
  await page.locator('.equipment-card').filter({ hasText: DEVICE_NAME }).getByText('вне сетки книги').waitFor();
  await page.locator('.equipment-card').filter({ hasText: DEVICE_NAME }).getByRole('button', { name: 'Показать на складе' }).click();
  if (!(await page.getByRole('button', { name: 'Склад', exact: true }).getAttribute('class'))?.includes('is-active')) {
    throw new Error('Переход «Показать на складе» не открыл вкладку склада для адреса вне сетки.');
  }
  await page.locator('canvas').first().waitFor({ state: 'visible', timeout: 20000 });

  stage = 'reload-persistence';
  const hasWebLocks = await page.evaluate(() => typeof navigator.locks?.request === 'function');
  if (!hasWebLocks) throw new Error('Web Locks API недоступен: проверка межвкладочной записи IndexedDB не запустилась.');
  await page.reload({ waitUntil: 'networkidle' });
  await openOperations();
  await page.locator('.op-journal').getByText(ITEM_NAME).first().waitFor();
  await page.locator('.op-journal').getByText('Автотест Playwright').first().waitFor();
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
  await page.getByRole('alert').getByRole('button', { name: 'Закрыть' }).click();
  await openOperations();
  await page.getByRole('button', { name: 'Подтвердить привязку журнала' }).waitFor();
  stage = 'confirm-journal-binding-independently';
  await page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Подтвердить привязку журнала' }).click();
  await page.getByRole('status').getByText('Журнал привязан к текущей книге.').waitFor();
  await openEquipmentTab();
  await page.getByRole('alert').getByText(/Реестр оборудования привязан к другой исходной книге/).waitFor();
  stage = 'confirm-equipment-binding-independently';
  await page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Подтвердить привязку реестра' }).click();
  await page.getByRole('status').getByText(/Реестр оборудования привязан к текущей книге/).waitFor();
  await page.getByRole('alert').getByText(/Реестр оборудования привязан к другой исходной книге/).waitFor({ state: 'detached' });
  await openOperations();
  await page.getByRole('button', { name: 'Подтвердить привязку журнала' }).waitFor({ state: 'detached' });
  const afterRejectedText = await page.locator('.app__source').innerText();
  const afterRejectedCount = Number(/позиций: (\d+)/.exec(afterRejectedText)?.[1]);
  if (afterRejectedCount !== initialCount + 1) throw new Error('Несовместимая книга была загружена: ' + afterRejectedText);
  await page.screenshot({ path: path.join(outputDir, '03-incompatible-book-blocked.png'), fullPage: true });

  stage = 'webgl-unavailable-fallback';
  const fallbackPage = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const fallbackPageErrors = [];
  fallbackPage.on('pageerror', (error) => fallbackPageErrors.push(error.message));
  await fallbackPage.addInitScript(() => {
    const nativeGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      if (typeof type === 'string' && type.toLowerCase().includes('webgl')) return null;
      return nativeGetContext.call(this, type, ...args);
    };
  });
  await fallbackPage.goto(baseURL, { waitUntil: 'networkidle' });
  await fallbackPage.getByRole('heading', { name: /WMS.*Адресный склад/ }).waitFor();
  await fallbackPage.getByRole('status').getByText(/3D-схема недоступна/).waitFor({ timeout: 20000 });
  await fallbackPage.screenshot({ path: path.join(outputDir, '10-webgl-unavailable-fallback.png'), fullPage: true });
  await fallbackPage.getByRole('button', { name: 'Операции' }).click();
  await fallbackPage.getByText('Журнал операций', { exact: false }).waitFor();
  if (fallbackPageErrors.length) {
    throw new Error('WebGL fallback оставил ошибки страницы: ' + JSON.stringify(fallbackPageErrors));
  }
  await fallbackPage.close();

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
    webglFallback: 'PASS',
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
      'test-results/10-webgl-unavailable-fallback.png',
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

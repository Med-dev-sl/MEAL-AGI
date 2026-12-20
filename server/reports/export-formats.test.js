import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildCsv,
  buildDocx,
  buildPdf,
  buildXlsx,
  buildZip,
  csvEscape,
} from './export-formats.js'
import { getDatasetFields } from './export-jobs.js'

test('dataset field selection is limited to the table whitelist', () => {
  assert.deepEqual(
    getDatasetFields('indicators', ['title', 'currentValue']),
    [
      { key: 'title', label: 'Indicator' },
      { key: 'currentValue', label: 'Current value' },
    ],
  )
  assert.throws(
    () => getDatasetFields('indicators', ['title', 'participantName']),
    /unsupported or duplicate field/i,
  )
  assert.throws(
    () => getDatasetFields('indicators', []),
    /at least one permitted field/i,
  )
})

test('CSV exports neutralize spreadsheet formulas and preserve quoting', () => {
  assert.equal(csvEscape('=SUM(A1:A2)'), '"\'=SUM(A1:A2)"')
  assert.equal(csvEscape('quoted "value"'), '"quoted ""value"""')
  const csv = buildCsv([['Title', 'Value'], ['=CMD()', 'safe']]).toString('utf8')
  assert.ok(csv.startsWith('\uFEFF'))
  assert.match(csv, /"'=CMD\(\)"/)
})

test('PDF exports produce a valid single-file PDF structure', () => {
  const pdf = buildPdf({
    title: 'Monthly learning brief',
    blocks: [
      { type: 'heading', text: 'Highlights' },
      { type: 'paragraph', text: 'Observed results stayed consistent with the approved evidence snapshot.' },
      { type: 'bullet', text: 'Indicator A: 12 of 20' },
    ],
  }).toString('latin1')
  assert.ok(pdf.startsWith('%PDF-1.4'))
  assert.match(pdf, /Monthly learning brief/)
  assert.match(pdf, /Indicator A: 12 of 20/)
  assert.match(pdf, /xref/)
  assert.ok(pdf.trimEnd().endsWith('%%EOF'))
})

test('DOCX and XLSX exports are stored ZIP packages with expected parts', () => {
  const docx = buildDocx({
    title: 'Indicator summary',
    blocks: [{ type: 'heading', text: 'Performance' }, { type: 'paragraph', text: 'Values recorded.' }],
  })
  assert.equal(docx.subarray(0, 2).toString('latin1'), 'PK')
  assert.ok(docx.includes(Buffer.from('word/document.xml')))
  assert.ok(docx.includes(Buffer.from('Indicator summary')))
  assert.ok(docx.includes(Buffer.from('Values recorded.')))

  const xlsx = buildXlsx({
    sheetName: 'Indicators',
    rows: [['Indicator', 'Current value'], ['Water coverage', '72%']],
  })
  assert.equal(xlsx.subarray(0, 2).toString('latin1'), 'PK')
  assert.ok(xlsx.includes(Buffer.from('xl/worksheets/sheet1.xml')))
  assert.ok(xlsx.includes(Buffer.from('Water coverage')))
  assert.ok(xlsx.includes(Buffer.from('72%')))

  const zip = buildZip([{ name: 'hello.txt', data: 'world' }])
  assert.ok(zip.includes(Buffer.from('hello.txt')))
})

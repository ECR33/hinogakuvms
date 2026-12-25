/**
 * 操作中の名簿シート（Google Spreadsheet）を開く URL を作る。
 * spreadsheet_id は catalog 行（hub /api/ledger/catalog）が持つ。
 */
export function sheetUrl(spreadsheetId: string) {
  return `https://docs.google.com/spreadsheets/d/${spreadsheetId.trim()}/edit`
}
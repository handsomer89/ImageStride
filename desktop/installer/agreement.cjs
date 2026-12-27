'use strict'

const path = require('node:path')
const { mkdir, writeFile } = require('node:fs/promises')
const { termsAt } = require('../agreement.cjs')

// NSIS reads LicenseData as a data file, independently of the script's input
// charset. Include a BOM and CRLF without editing either source document.
function installerText(root) {
  const { agreement, license } = termsAt(root)
  const sections = [agreement, '软件许可证 / LICENSE · CC BY-NC-SA 4.0', license]
  return '\uFEFF' + sections.join('\n\n').replaceAll('\n', '\r\n')
}
async function prepareAgreement(root, file) {
  const content = installerText(root)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content, 'utf8')
}
module.exports = { installerText, prepareAgreement }

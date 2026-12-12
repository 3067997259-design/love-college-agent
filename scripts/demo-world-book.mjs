import { newBook, openBook, resumeBook } from './world-book-fixture.mjs'

const book = process.argv[2] ? await resumeBook(process.argv[2]) : await newBook({ lab: true })
book.env.LCA_TEST_SILENT = '0'
const win = await openBook(book)
try {
  await win.page.getByRole('region', { name: '书签故事' }).waitFor()
  console.log('已打开隔离书页。以后继续这本书请运行 pnpm demo:world-book ' + book.code)
  await win.app.waitForEvent('close', { timeout: 0 })
} finally {
  await win.close()
}

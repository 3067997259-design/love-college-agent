import { newBook, openBook, resumeBook } from './world-book-fixture.mjs'

const interludes = process.argv[2] === '--interludes'
const code = process.argv[interludes ? 3 : 2]
const book = code ? await resumeBook(code) : await newBook({ lab: true, interludes })
if (interludes && !book.env.LCA_BOOK_INTERLUDES) throw new Error('这本书属于原来的书签演示，请使用 pnpm demo:world-book 打开。')
book.env.LCA_TEST_SILENT = '0'
const win = await openBook(book)
try {
  await win.page.getByRole('region', { name: '书签故事' }).waitFor()
  console.log('已打开隔离书页。以后继续这本书请运行 pnpm demo:world-book ' + book.code)
  await win.app.waitForEvent('close', { timeout: 0 })
} finally {
  await win.close()
}

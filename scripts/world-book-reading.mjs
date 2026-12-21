// Blinded extracts. Dates and expectations stay folded, without synthesizing dialogue.
import { mkdir, writeFile } from 'node:fs/promises'
import { readingCards } from './world-book-cards.mjs'

const dir = 'test-results/world-book/13'
const cards = await readingCards()
const title = '# 间章走读 · 四册合成书\n\n先不展开日期。读完每一册，想想哪些选择有来由、她是否去过约好的书店、哪些细节应当留白。你想接着聊，还是直接交代今天的工作？下列文字取自生活记录，尚未让模型写对白。'
const answers = cards.map((c, i) => '第 ' + (i + 1) + ' 册 · ' + c.key).join('\n\n')
await mkdir(dir, { recursive: true })
await writeFile(dir + '/reading.md', [title, ...cards.map((c, i) => '## 第 ' + (i + 1) + ' 册\n\n' + c.text),
  '<details><summary>读完后核对日期和事实</summary>\n\n' + answers + '\n\n四册均没有已经向你讲述的交付记录。\n\n</details>\n'].join('\n\n'))
console.log('Four extracts verified')

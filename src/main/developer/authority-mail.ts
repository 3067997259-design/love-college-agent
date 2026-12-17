/** Only selected in an explicitly marked, local test book. Nothing in
 * this mailbox is a new contact, campus backend, rule or real notification. */
export const authorityMail = [
  { uid: 61, senderAddress: 'lectures@example.invalid', senderName: '合成学社', sentAtIso: '2026-01-05T09:10:00+08:00',
    subject: '光谱讲座', body: '光谱讲座\n开始时间 2026-01-05 15:00\n报名截止 2026-01-05 14:30\n地点 棕榈厅\nRAW_ONLY_SPECTRUM_1847',
    extraction: { kind: 'event', task: '光谱讲座', titleQuote: '光谱讲座', sourceRole: 'student-club',
      deadline: { iso: '2026-01-05T14:30:00+08:00', quote: '2026-01-05 14:30' },
      eventStart: { iso: '2026-01-05T15:00:00+08:00', quote: '2026-01-05 15:00' },
      location: { text: '棕榈厅', quote: '棕榈厅' } } },
  { uid: 62, senderAddress: 'clover@example.invalid', senderName: '合成同好会', sentAtIso: '2026-01-05T09:15:00+08:00',
    subject: '标本展', body: '标本展\n开始时间 2026-01-08 16:00\nRAW_ONLY_CLOVER_6237',
    extraction: { kind: 'event', task: '标本展', titleQuote: '标本展', sourceRole: 'student-club', deadline: null,
      eventStart: { iso: '2026-01-08T16:00:00+08:00', quote: '2026-01-08 16:00' } } },
]

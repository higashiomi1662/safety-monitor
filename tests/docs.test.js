// 安全資料PDF（Storage 保存・年度別表示）のテスト
import { describe, it, expect, afterEach, vi } from 'vitest'
import { loadApp } from './helpers/loadApp.js'

let app
afterEach(() => app?.close())

const NOW = '2026-12-10T09:00:00'
const MB = 1024 * 1024

// 偽の Firebase（Storage への保存・削除を記録する）
const makeFakeFS = (opts = {}) => {
  const fs = {
    fsLoad: () => Promise.resolve({}),
    fsSave: vi.fn(() => Promise.resolve()),
    fsGetNMReports: () => Promise.resolve([]),
    fsGetMcCheck: () => Promise.resolve({}),
    fsSaveMcCheck: () => Promise.resolve(),
    fsUploadDoc: vi.fn(
      opts.upload ??
        (async (file, id) => ({ url: 'https://storage.test/' + id + '.pdf?token=a&b=1', path: 'otherDocs/' + id + '.pdf' })),
    ),
    fsDeleteFile: vi.fn(opts.del ?? (async () => {})),
  }
  return fs
}

// jsdom の File を作る（size は上書きできる）
const makeFile = (win, name, { type = 'application/pdf', size } = {}) => {
  const f = new win.File(['%PDF-1.4 test'], name, { type })
  if (size !== undefined) Object.defineProperty(f, 'size', { value: size })
  return f
}

// 保存済みデータを入れて起動する
const seed = (otherDocs) => ({ safety_data_v93: JSON.stringify({ otherDocs }) })

const startApp = ({ fs, otherDocs } = {}) => {
  app = loadApp({
    now: NOW,
    localStorage: otherDocs ? seed(otherDocs) : undefined,
    beforeParse(win) {
      if (fs) win.FS = fs
    },
  })
  app.win.openAdmin()
  return app
}

const rows = (doc) => Array.from(doc.querySelectorAll('#other-docs-list .doc-row'))
const tabs = (doc) => Array.from(doc.querySelectorAll('#doc-fy-tabs [role="tab"]'))
const tabOf = (doc, fy) => doc.querySelector(`#doc-fy-tabs [role="tab"][data-fy="${fy}"]`)
const panelMsg = (doc) => doc.getElementById('doc-upload-msg').textContent

describe('年度の計算', () => {
  it('fiscalYearOf: 3/31 は前年度、4/1 は当年度、1/1 は前年度', () => {
    app = loadApp({ now: NOW })
    const { win } = app
    expect(win.fiscalYearOf('2026-03-31')).toBe(2025)
    expect(win.fiscalYearOf('2026-04-01')).toBe(2026)
    expect(win.fiscalYearOf('2027-01-01')).toBe(2026)
    expect(win.fiscalYearOf('2026-12-31')).toBe(2026)
  })

  it('fiscalYearLabel と fiscalYearRangeText', () => {
    app = loadApp({ now: NOW })
    const { win } = app
    expect(win.fiscalYearLabel(2026)).toBe('2026年度（2026年4月〜2027年3月）')
    expect(win.fiscalYearRangeText(2026)).toBe('2026年4月1日〜2027年3月31日')
  })
})

describe('資料を追加パネル', () => {
  it('年度の選択肢の初期値は今日の年度（2026-12-10 → 2026）', () => {
    startApp({ fs: makeFakeFS() })
    const sel = app.doc.getElementById('doc-fy-select')
    expect(sel.value).toBe('2026')
    const labels = Array.from(sel.options).map((o) => o.textContent)
    // 今年度+1 から 今年度-5 まで
    expect(labels[0]).toBe('2027年度（2027年4月〜2028年3月）')
    expect(labels).toContain('2026年度（2026年4月〜2027年3月）')
    expect(labels[labels.length - 1]).toBe('2021年度（2021年4月〜2022年3月）')
    expect(app.doc.getElementById('sec-docs').textContent).toContain('どの年度の資料ですか')
    expect(app.doc.getElementById('doc-add-btn').textContent).toContain('PDFを選んで追加')
    expect(app.doc.getElementById('sec-docs').textContent).toContain('1ファイル20MBまで')
  })

  it('データに古い年度があれば、選択肢はその年度まで広がる', () => {
    startApp({ fs: makeFakeFS(), otherDocs: [{ id: 'o1', name: '古い', date: '2018-05-01', size: 1, fy: 2018, url: 'u', path: 'p' }] })
    const sel = app.doc.getElementById('doc-fy-select')
    const values = Array.from(sel.options).map((o) => o.value)
    expect(values[values.length - 1]).toBe('2018')
  })

  it('偽の fsUploadDoc で追加すると、選んだ年度・url・path が付き、pdfData は無い', async () => {
    const fs = makeFakeFS()
    startApp({ fs })
    const { win, doc } = app
    doc.getElementById('doc-fy-select').value = '2025'
    await win.addOtherDoc([makeFile(win, '足場点検要領.pdf', { size: 420 * 1024 })])
    expect(fs.fsUploadDoc).toHaveBeenCalledTimes(1)
    const [file, id] = fs.fsUploadDoc.mock.calls[0]
    expect(file.name).toBe('足場点検要領.pdf')
    const docs = win.D.otherDocs
    expect(docs.length).toBe(1)
    expect(docs[0].id).toBe(id)
    expect(docs[0].name).toBe('足場点検要領')
    expect(docs[0].fy).toBe(2025)
    expect(docs[0].date).toBe('2026-12-10')
    expect(docs[0].size).toBe(420 * 1024)
    expect(docs[0].url).toBe('https://storage.test/' + id + '.pdf?token=a&b=1')
    expect(docs[0].path).toBe('otherDocs/' + id + '.pdf')
    expect('pdfData' in docs[0]).toBe(false)
  })

  it('アップロード中は進み具合を出し、ボタンを押せなくし、終わったら戻す', async () => {
    const resolvers = []
    const fs = makeFakeFS({
      upload: (file, id) => new Promise((r) => resolvers.push(() => r({ url: 'https://s/' + id, path: 'otherDocs/' + id + '.pdf' }))),
    })
    startApp({ fs })
    const { win, doc } = app
    const p = win.addOtherDoc([makeFile(win, 'a.pdf'), makeFile(win, 'b.pdf')])
    const btn = doc.getElementById('doc-add-btn')
    const prog = doc.getElementById('doc-upload-progress')
    expect(btn.disabled).toBe(true)
    expect(prog.hidden).toBe(false)
    expect(prog.textContent).toContain('アップロード中… 1 / 2')
    resolvers.shift()()
    await new Promise((r) => setTimeout(r, 0))
    expect(prog.textContent).toContain('アップロード中… 2 / 2')
    resolvers.shift()()
    await p
    expect(btn.disabled).toBe(false)
    expect(prog.hidden).toBe(true)
    expect(win.D.otherDocs.length).toBe(2)
  })

  it('20MB を超えるファイルは飛ばし、名前を挙げて知らせる', async () => {
    const fs = makeFakeFS()
    startApp({ fs })
    const { win, doc } = app
    await win.addOtherDoc([makeFile(win, '大きすぎる.pdf', { size: 20 * MB + 1 })])
    expect(fs.fsUploadDoc).not.toHaveBeenCalled()
    expect(win.D.otherDocs.length).toBe(0)
    expect(panelMsg(doc)).toContain('大きすぎる.pdf')
    expect(panelMsg(doc)).toContain('20MB')
  })

  it('ちょうど 20MB は追加できる', async () => {
    const fs = makeFakeFS()
    startApp({ fs })
    const { win } = app
    await win.addOtherDoc([makeFile(win, 'ぎりぎり.pdf', { size: 20 * MB })])
    expect(win.D.otherDocs.length).toBe(1)
  })

  it('PDF 以外は飛ばす', async () => {
    const fs = makeFakeFS()
    startApp({ fs })
    const { win } = app
    await win.addOtherDoc([makeFile(win, '写真.png', { type: 'image/png' })])
    expect(fs.fsUploadDoc).not.toHaveBeenCalled()
    expect(win.D.otherDocs.length).toBe(0)
  })

  it('FS が無いときは「オフラインのため登録できません」と知らせ、何も足さない', async () => {
    startApp()
    const { win, doc } = app
    await win.addOtherDoc([makeFile(win, 'a.pdf')])
    expect(win.D.otherDocs.length).toBe(0)
    expect(panelMsg(doc)).toContain('オフラインのため登録できません')
  })

  it('fsUploadDoc が無い古い FS でもオフライン扱いにする', async () => {
    const fs = makeFakeFS()
    delete fs.fsUploadDoc
    startApp({ fs })
    const { win, doc } = app
    await win.addOtherDoc([makeFile(win, 'a.pdf')])
    expect(win.D.otherDocs.length).toBe(0)
    expect(panelMsg(doc)).toContain('オフラインのため登録できません')
  })

  it('アップロードに失敗したものは足さず、名前を挙げて知らせる（成功分は足す）', async () => {
    const fs = makeFakeFS({
      upload: async (file, id) => {
        if (file.name === 'だめ.pdf') throw new Error('storage/unauthorized')
        return { url: 'https://s/' + id, path: 'otherDocs/' + id + '.pdf' }
      },
    })
    startApp({ fs })
    const { win, doc } = app
    const warn = vi.spyOn(win.console, 'warn').mockImplementation(() => {})
    await win.addOtherDoc([makeFile(win, 'だめ.pdf'), makeFile(win, 'よい.pdf')])
    expect(win.D.otherDocs.map((d) => d.name)).toEqual(['よい'])
    expect(panelMsg(doc)).toContain('だめ.pdf')
    expect(warn).toHaveBeenCalled()
  })

  it('persist の後も url と path が localStorage に残り、pdfData は入らない', async () => {
    const fs = makeFakeFS()
    startApp({ fs })
    const { win } = app
    await win.addOtherDoc([makeFile(win, '手順書.pdf')])
    const saved = JSON.parse(win.localStorage.getItem('safety_data_v93')).otherDocs
    expect(saved.length).toBe(1)
    expect(saved[0].url).toBe(win.D.otherDocs[0].url)
    expect(saved[0].path).toBe(win.D.otherDocs[0].path)
    expect(saved[0].fy).toBe(2026)
    expect(saved[0].pdfData || '').toBe('')
  })
})

describe('年度別の一覧', () => {
  const sample = [
    { id: 'a', name: '今年1', date: '2026-04-01', size: 1024, fy: 2026, url: 'https://s/a', path: 'otherDocs/a.pdf' },
    { id: 'b', name: '今年2', date: '2027-03-31', size: 1024, url: 'https://s/b', path: 'otherDocs/b.pdf' }, // fy 無し → 日付で補う
    { id: 'c', name: '昨年1', date: '2026-03-31', size: 2048, url: 'https://s/c', path: 'otherDocs/c.pdf' }, // fy 無し → 2025
    { id: 'd', name: '一昨年', date: '2024-06-10', size: 1, fy: 2024, url: 'https://s/d', path: 'otherDocs/d.pdf' },
  ]

  it('年度タブは今年度とデータのある年度を新しい順に並べ、件数が合っている', () => {
    startApp({ fs: makeFakeFS(), otherDocs: sample })
    const { doc } = app
    expect(doc.getElementById('doc-fy-tabs').getAttribute('role')).toBe('tablist')
    expect(tabs(doc).map((t) => t.dataset.fy)).toEqual(['2026', '2025', '2024'])
    expect(tabOf(doc, 2026).textContent.replace(/\s+/g, ' ').trim()).toBe('2026年度 2')
    expect(tabOf(doc, 2025).textContent).toContain('1')
    // 初期表示は今年度
    expect(tabOf(doc, 2026).getAttribute('aria-selected')).toBe('true')
    expect(doc.getElementById('doc-fy-range').textContent).toContain('2026年4月1日〜2027年3月31日')
    expect(rows(doc).map((r) => r.dataset.id).sort()).toEqual(['a', 'b'])
  })

  it('タブを押すとその年度の資料だけになる', () => {
    startApp({ fs: makeFakeFS(), otherDocs: sample })
    const { doc } = app
    tabOf(doc, 2025).click()
    expect(tabOf(doc, 2025).getAttribute('aria-selected')).toBe('true')
    expect(rows(doc).map((r) => r.dataset.id)).toEqual(['c'])
    expect(doc.getElementById('doc-fy-range').textContent).toContain('2025年4月1日〜2026年3月31日')
  })

  it('資料が1件も無くても今年度のタブは出る', () => {
    startApp({ fs: makeFakeFS() })
    const { doc } = app
    expect(tabs(doc).map((t) => t.dataset.fy)).toEqual(['2026'])
    expect(tabOf(doc, 2026).textContent).toContain('0')
    expect(doc.getElementById('other-docs-list').textContent).toContain('ありません')
  })

  it('各行に名前・登録日・サイズ・開くリンク・年度の変更・削除が出る', () => {
    startApp({ fs: makeFakeFS(), otherDocs: [{ id: 'x', name: '安全基準書', date: '2026-12-03', size: 420 * 1024, fy: 2026, url: 'https://s/x?a=1&b=2', path: 'otherDocs/x.pdf' }] })
    const { doc } = app
    const row = rows(doc)[0]
    expect(row.querySelector('.doc-name-input').value).toBe('安全基準書')
    expect(row.textContent).toContain('12月3日 登録・420KB')
    const a = row.querySelector('a')
    expect(a.textContent).toContain('開く')
    expect(a.getAttribute('href')).toBe('https://s/x?a=1&b=2')
    expect(a.getAttribute('target')).toBe('_blank')
    expect(a.getAttribute('rel')).toBe('noopener')
    expect(row.querySelector('select[aria-label="年度を変更"]').value).toBe('2026')
    expect(row.querySelector('button.btn-del').textContent).toContain('削除')
  })

  it('年度を変更すると別の年度に移る', () => {
    startApp({ fs: makeFakeFS(), otherDocs: sample })
    const { win, doc } = app
    const sel = rows(doc).find((r) => r.dataset.id === 'a').querySelector('select[aria-label="年度を変更"]')
    sel.value = '2025'
    sel.dispatchEvent(new win.Event('change', { bubbles: true }))
    expect(win.D.otherDocs.find((d) => d.id === 'a').fy).toBe(2025)
    expect(rows(doc).map((r) => r.dataset.id)).toEqual(['b'])
    expect(tabOf(doc, 2026).textContent).toContain('1')
    expect(tabOf(doc, 2025).textContent).toContain('2')
    const saved = JSON.parse(win.localStorage.getItem('safety_data_v93')).otherDocs
    expect(saved.find((d) => d.id === 'a').fy).toBe(2025)
  })

  it('changeOtherDocFy を直接呼んでも移る', () => {
    startApp({ fs: makeFakeFS(), otherDocs: sample })
    const { win, doc } = app
    win.changeOtherDocFy('d', '2026')
    expect(win.D.otherDocs.find((d) => d.id === 'd').fy).toBe(2026)
    expect(rows(doc).map((r) => r.dataset.id).sort()).toEqual(['a', 'b', 'd'])
  })

  it('url も pdfData も無い古いデータは「再登録」と出し、開くリンクを出さない', () => {
    startApp({ fs: makeFakeFS(), otherDocs: [{ id: 'old', name: '旧資料', date: '2026-05-01', size: 100, pdfData: '' }] })
    const { doc } = app
    const row = rows(doc)[0]
    expect(row.querySelector('.chip.tone-warn').textContent).toBe('ファイル未保存・再登録してください')
    expect(row.textContent).toContain('v178以前に登録した資料は、PDF本体が残っていません。同じPDFを追加し直してから、この行を削除してください。')
    expect(row.querySelector('a')).toBeNull()
  })

  it('pdfData だけが残っている古いデータは、その data URL で開ける', () => {
    startApp({ fs: makeFakeFS() })
    const { win, doc } = app
    win.D.otherDocs = [{ id: 'm', name: 'メモリ上', date: '2026-05-01', size: 100, pdfData: 'data:application/pdf;base64,AAAA' }]
    win.renderOtherDocs()
    const a = rows(doc)[0].querySelector('a')
    expect(a.getAttribute('href')).toBe('data:application/pdf;base64,AAAA')
    expect(rows(doc)[0].querySelector('.chip.tone-warn')).toBeNull()
  })

  it('名前はエスケープされる', () => {
    const evil = '"><img src=x onerror="window.__xss=1">'
    startApp({ fs: makeFakeFS(), otherDocs: [{ id: 'e', name: evil, date: '2026-05-01', size: 1, fy: 2026, url: 'https://s/e"><b>x</b>', path: 'otherDocs/e.pdf' }] })
    const { win, doc } = app
    const row = rows(doc)[0]
    expect(row.querySelector('img')).toBeNull()
    expect(row.querySelector('b')).toBeNull()
    expect(row.querySelector('.doc-name-input').value).toBe(evil)
    expect(row.querySelector('a').getAttribute('href')).toBe('https://s/e"><b>x</b>')
    expect(win.__xss).toBeUndefined()
  })
})

describe('削除', () => {
  it('削除すると fsDeleteFile(path) が呼ばれ、一覧から消える', async () => {
    const fs = makeFakeFS()
    startApp({ fs, otherDocs: [{ id: 'a', name: 'A', date: '2026-05-01', size: 1, fy: 2026, url: 'https://s/a', path: 'otherDocs/a.pdf' }] })
    const { win, doc } = app
    await win.deleteOtherDoc('a')
    expect(fs.fsDeleteFile).toHaveBeenCalledWith('otherDocs/a.pdf')
    expect(win.D.otherDocs.length).toBe(0)
    expect(rows(doc).length).toBe(0)
  })

  it('Storage の削除に失敗しても一覧からは消し、console.warn に残す', async () => {
    const fs = makeFakeFS({ del: async () => { throw new Error('storage/object-not-found') } })
    startApp({ fs, otherDocs: [{ id: 'a', name: 'A', date: '2026-05-01', size: 1, fy: 2026, url: 'https://s/a', path: 'otherDocs/a.pdf' }] })
    const { win } = app
    const warn = vi.spyOn(win.console, 'warn').mockImplementation(() => {})
    await win.deleteOtherDoc('a')
    expect(win.D.otherDocs.length).toBe(0)
    expect(warn).toHaveBeenCalled()
  })

  it('path の無い古いデータは fsDeleteFile を呼ばずに消す', async () => {
    const fs = makeFakeFS()
    startApp({ fs, otherDocs: [{ id: 'old', name: '旧', date: '2026-05-01', size: 1 }] })
    const { win } = app
    await win.deleteOtherDoc('old')
    expect(fs.fsDeleteFile).not.toHaveBeenCalled()
    expect(win.D.otherDocs.length).toBe(0)
  })
})

describe('開くリンクの安全性', () => {
  it('url が https: / data:application/pdf 以外（javascript: など）なら開くリンクを出さない', () => {
    startApp({ otherDocs: [{ id: 'bad', name: '危険', date: '2026-12-03', size: 1, fy: 2026, url: 'javascript:alert(1)', path: 'otherDocs/bad.pdf' }] })
    const { doc } = app
    expect(doc.querySelector('#other-docs-list a.doc-open')).toBe(null)
    expect(doc.getElementById('other-docs-list').innerHTML).not.toContain('javascript:')
  })
})

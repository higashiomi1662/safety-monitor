// ヒヤリハットの承認・差し戻し・グッド（管理画面）と、記録タブでの公開のテスト
import { describe, it, expect, afterEach, vi } from 'vitest'
import { loadApp } from './helpers/loadApp.js'

let app
afterEach(() => app?.close())

// 日本時間 2026-12-10 12:00（今年度は 2026-04-01〜2027-03-31）
const NOW = '2026-12-10T03:00:00Z'

// 並びは Firestore と同じとは限らないよう、わざとばらばらにしておく
const fixture = () => [
  { _fsId: 'f2', submittedAt: '2026-11-20T01:00:00.000Z', dt: '2026-11-20T10:00', loc: '第二倉庫', type: '転倒', dept: '品質管理室', name: '佐藤 花子', desc: '床が濡れていた', comment: '', photos: [], status: 'approved' },
  { _fsId: 'f5', submittedAt: '2026-09-01T01:00:00.000Z', dt: '2026-09-01T08:00', loc: '駐車場', type: '交通', dept: '総務部', name: '旧報告 者', desc: '以前の報告', comment: '', photos: [] },
  { _fsId: 'f1', submittedAt: '2026-12-01T01:00:00.000Z', dt: '2026-12-01T09:00', loc: '第一工場', type: '挟まれ', dept: '製造部', name: '山田 太郎', desc: '手を挟みそうになった', comment: 'カバーを付ける', photos: [], status: 'approved', good: true, goodAt: '2026-12-02T00:00:00.000Z' },
  { _fsId: 'f4', submittedAt: '2026-10-01T01:00:00.000Z', dt: '2026-10-01T09:00', loc: '事務所', type: '転倒', dept: '総務部', name: '田中 次郎', desc: '差し戻した報告', comment: '', photos: [], status: 'returned' },
  { _fsId: 'f3', submittedAt: '2026-12-05T01:00:00.000Z', dt: '2026-12-05T09:00', loc: '第一工場', type: '挟まれ', dept: '製造部', name: '鈴木 一郎', desc: '承認待ちの報告', comment: '', photos: [], status: 'pending' },
  { submittedAt: '2026-12-09T01:00:00.000Z', dt: '2026-12-09T09:00', loc: '第一工場', type: '転倒', dept: '製造部', name: '未同期 さん', desc: 'まだ送信中の報告', comment: '', photos: [], status: 'pending' },
  { _fsId: 'f7', submittedAt: '2026-03-15T01:00:00.000Z', dt: '2026-03-15T09:00', loc: '第三倉庫', type: '落下', dept: '製造部', name: '前年度 さん', desc: '前年度の報告', comment: '', photos: [], status: 'approved' },
]

const load = (opts = {}) =>
  loadApp({ now: NOW, localStorage: { nm_reports: JSON.stringify(opts.reports ?? fixture()) }, beforeParse: opts.beforeParse })

const flush = () => new Promise((r) => setTimeout(r, 0))
const find = (win, key) => win.getNMReports().find((r) => win.nmKey(r) === key)
const stored = (win) => JSON.parse(win.localStorage.getItem('nm_reports'))
const cards = (doc) => [...doc.querySelectorAll('#nm-report-list .report-card')]
const cardOf = (doc, key) => cards(doc).find((c) => c.dataset.nmKey === key)

// FS の偽物（呼び出しを記録する）
const fakeFS = (overrides = {}) => (win) => {
  win.__calls = { update: [], del: [], get: 0 }
  win.FS = {
    fsGetNMReports: () => {
      win.__calls.get++
      return Promise.resolve(win.__remote ?? JSON.parse(win.localStorage.getItem('nm_reports') || '[]'))
    },
    fsAddNMReport: () => Promise.resolve('new-id'),
    fsDeleteNMReport: (id) => {
      win.__calls.del.push(id)
      return Promise.resolve()
    },
    fsDeletePhotos: () => {},
    fsUpdateNMReport: (id, patch) => {
      win.__calls.update.push([id, patch])
      return Promise.resolve()
    },
    ...overrides,
  }
}

describe('状態の基本関数', () => {
  it('nmStatus は status が無ければ pending、nmKey は _fsId を優先する', () => {
    app = load()
    const { win } = app
    expect(win.nmStatus({})).toBe('pending')
    expect(win.nmStatus({ status: 'approved' })).toBe('approved')
    expect(win.nmStatus({ status: 'returned' })).toBe('returned')
    expect(win.nmKey({ _fsId: 'x', submittedAt: 's' })).toBe('x')
    expect(win.nmKey({ submittedAt: 's' })).toBe('s')
  })

  it('approvedNMReports は承認済みだけを submittedAt の新しい順で返す', () => {
    app = load()
    expect(app.win.approvedNMReports().map((r) => r._fsId)).toEqual(['f1', 'f2', 'f7'])
  })

  it('nmFiscalYearStart は 4 月始まりの年度の開始日を返す', () => {
    app = load()
    const { win } = app
    expect(win.nmFiscalYearStart(new win.Date(2026, 11, 10))).toBe('2026-04-01')
    expect(win.nmFiscalYearStart(new win.Date(2027, 2, 31))).toBe('2026-04-01')
    expect(win.nmFiscalYearStart(new win.Date(2027, 3, 1))).toBe('2027-04-01')
  })
})

describe('報告の送信', () => {
  it('送信した報告は承認待ち（pending）になり、完了画面で記録タブに載る条件を伝える', async () => {
    app = loadApp({ now: NOW })
    const { win, doc } = app
    win.openNM()
    doc.getElementById('nm-desc').value = '油で滑りそうになった'
    await win.submitNM()
    expect(win.getNMReports().at(-1).status).toBe('pending')
    expect(doc.querySelector('#nm-success p').textContent).toContain('承認すると、記録タブに載ります')
  })
})

describe('受信箱（管理画面）', () => {
  it('承認待ち／承認済み／差し戻しのタブに件数が付き、初期は承認待ちを新しい順に出す', () => {
    app = load()
    const { win, doc } = app
    win.renderAdmin()
    const tablist = doc.querySelector('#sec-nm-reports [role="tablist"]')
    expect(tablist).not.toBe(null)
    const tabs = [...tablist.querySelectorAll('[role="tab"]')]
    expect(tabs.map((t) => t.textContent.replace(/\s+/g, ''))).toEqual(['承認待ち3', '承認済み3', '差し戻し1'])
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false'])
    // 未同期（submittedAt がキー）→ f3 → f5（status 無し）
    expect(cards(doc).map((c) => c.dataset.nmKey)).toEqual(['2026-12-09T01:00:00.000Z', 'f3', 'f5'])
  })

  it('タブを押すと絞り込みが変わる', () => {
    app = load()
    const { win, doc } = app
    win.renderAdmin()
    doc.querySelectorAll('#sec-nm-reports [role="tab"]')[1].click()
    expect(win.eval('nmInboxFilter')).toBe('approved')
    expect(cards(doc).map((c) => c.dataset.nmKey)).toEqual(['f1', 'f2', 'f7'])
    expect(doc.querySelectorAll('#sec-nm-reports [role="tab"]')[1].getAttribute('aria-selected')).toBe('true')
    doc.querySelectorAll('#sec-nm-reports [role="tab"]')[2].click()
    expect(cards(doc).map((c) => c.dataset.nmKey)).toEqual(['f4'])
  })

  it('カードに状態・受付日時・場所／種類・部門／報告者・内容・改善提案と 4 つのボタンを出す', () => {
    app = load()
    const { win, doc } = app
    win.renderAdmin()
    win.setNMInboxFilter('approved')
    const c = cardOf(doc, 'f1')
    const text = c.textContent
    for (const s of ['承認済み', '2026-12-01 10:00', '第一工場', '挟まれ', '製造部', '山田 太郎', '手を挟みそうになった', 'カバーを付ける']) {
      expect(text).toContain(s)
    }
    const labels = [...c.querySelectorAll('button')].map((b) => b.textContent.trim())
    expect(labels).toEqual(['承認', '差し戻し', 'グッド済み', '削除'])
  })

  it('以前の承認待ち（status 無し）があれば注意帯と「まとめて承認」を出す', () => {
    app = load()
    const { win, doc } = app
    win.renderAdmin()
    const sec = doc.getElementById('sec-nm-reports')
    expect(sec.textContent).toContain('まとめて承認')
    app.close()
    app = load({ reports: fixture().filter((r) => r._fsId !== 'f5') })
    app.win.renderAdmin()
    expect(app.doc.getElementById('sec-nm-reports').textContent).not.toContain('まとめて承認')
  })

  it('_fsId が無い報告は「同期待ち」と表示し、ボタンを出さず操作もできない', async () => {
    app = load({ beforeParse: fakeFS() })
    const { win, doc } = app
    await flush()
    win.renderAdmin()
    const key = '2026-12-09T01:00:00.000Z'
    const c = cardOf(doc, key)
    expect(c.textContent).toContain('同期待ち')
    expect(c.querySelectorAll('button').length).toBe(0)
    await win.setNMStatus(key, 'approved')
    expect(win.nmStatus(find(win, key))).toBe('pending')
    expect(win.__calls.update.length).toBe(0)
    expect(doc.getElementById('save-toast').textContent).toContain('同期待ちのため操作できません')
  })
})

describe('承認・差し戻し', () => {
  it('承認すると先に画面と端末を更新し、fsUpdateNMReport を呼び、成功したら再取得する', async () => {
    app = load({ beforeParse: fakeFS() })
    const { win, doc } = app
    await flush()
    win.renderAdmin()
    const getBefore = win.__calls.get
    cardOf(doc, 'f3').querySelector('.nm-btn-approve').click()
    // 先に反映されている
    expect(find(win, 'f3').status).toBe('approved')
    expect(stored(win).find((r) => r._fsId === 'f3').status).toBe('approved')
    expect(cardOf(doc, 'f3')).toBe(undefined) // 承認待ちタブから消える
    expect(win.__calls.update.length).toBe(1)
    const [id, patch] = win.__calls.update[0]
    expect(id).toBe('f3')
    expect(patch.status).toBe('approved')
    expect(patch.reviewedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    await flush()
    expect(win.__calls.get).toBeGreaterThan(getBefore)
  })

  it('差し戻しも同じように更新する', async () => {
    app = load({ beforeParse: fakeFS() })
    const { win, doc } = app
    await flush()
    win.renderAdmin()
    cardOf(doc, 'f3').querySelector('.nm-btn-return').click()
    expect(find(win, 'f3').status).toBe('returned')
    expect(win.__calls.update[0][1].status).toBe('returned')
  })

  it('Firestore の更新に失敗したら元の値に戻し、エラーを知らせる', async () => {
    app = load({
      beforeParse: fakeFS({ fsUpdateNMReport: () => Promise.reject(new Error('permission-denied')) }),
    })
    const { win, doc } = app
    await flush()
    win.renderAdmin()
    const p = win.setNMStatus('f3', 'approved')
    expect(find(win, 'f3').status).toBe('approved')
    await p
    await flush()
    expect(find(win, 'f3').status).toBe('pending')
    expect(find(win, 'f3').reviewedAt).toBeUndefined()
    expect(stored(win).find((r) => r._fsId === 'f3').status).toBe('pending')
    expect(cardOf(doc, 'f3')).not.toBe(undefined)
    expect(doc.getElementById('save-toast').textContent).toContain('失敗')
  })

  it('window.FS が無いときは端末内だけ更新する', async () => {
    app = load()
    const { win } = app
    await win.setNMStatus('f3', 'approved')
    expect(stored(win).find((r) => r._fsId === 'f3').status).toBe('approved')
  })
})

describe('グッド', () => {
  it('押すと aria-pressed と文字が変わり、もう一度押すと外れる', async () => {
    app = load({ beforeParse: fakeFS() })
    const { win, doc } = app
    await flush()
    win.renderAdmin()
    let btn = cardOf(doc, 'f3').querySelector('.nm-btn-good')
    expect(btn.getAttribute('aria-pressed')).toBe('false')
    expect(btn.textContent.trim()).toBe('グッド')
    btn.click()
    btn = cardOf(doc, 'f3').querySelector('.nm-btn-good')
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(btn.textContent.trim()).toBe('グッド済み')
    expect(find(win, 'f3').good).toBe(true)
    expect(find(win, 'f3').goodAt).toMatch(/^\d{4}-/)
    expect(win.__calls.update[0]).toEqual(['f3', { good: true, goodAt: find(win, 'f3').goodAt }])
    await flush()
    cardOf(doc, 'f3').querySelector('.nm-btn-good').click()
    expect(find(win, 'f3').good).toBe(false)
    expect(cardOf(doc, 'f3').querySelector('.nm-btn-good').getAttribute('aria-pressed')).toBe('false')
    expect(win.__calls.update[1]).toEqual(['f3', { good: false, goodAt: null }])
  })

  it('グッドの更新に失敗したら元に戻す', async () => {
    app = load({ beforeParse: fakeFS({ fsUpdateNMReport: () => Promise.reject(new Error('x')) }) })
    const { win } = app
    await flush()
    await win.toggleNMGood('f3')
    expect(find(win, 'f3').good).toBeFalsy()
  })
})

describe('まとめて承認', () => {
  it('status の無い報告だけを承認し、明示的に pending の報告は残す', async () => {
    app = load({ beforeParse: fakeFS() })
    const { win, doc } = app
    await flush()
    win.renderAdmin()
    await win.approveAllLegacyNM()
    expect(find(win, 'f5').status).toBe('approved')
    expect(find(win, 'f3').status).toBe('pending')
    expect(find(win, '2026-12-09T01:00:00.000Z').status).toBe('pending')
    expect(find(win, 'f4').status).toBe('returned')
    expect(win.__calls.update.map((c) => c[0])).toEqual(['f5'])
    expect(doc.getElementById('sec-nm-reports').textContent).not.toContain('まとめて承認')
  })
})

describe('削除', () => {
  it('キーで指定した報告だけを消し、Firestore でも同じ報告を消す', async () => {
    app = load({ beforeParse: fakeFS() })
    const { win, doc } = app
    await flush()
    win.renderAdmin()
    cardOf(doc, 'f5').querySelector('.btn-del').click()
    expect(win.getNMReports().map((r) => r._fsId)).not.toContain('f5')
    expect(win.getNMReports().length).toBe(6)
    expect(win.__calls.del).toEqual(['f5'])
  })

  it('並び順に関係なく、指定したキーの報告を消す（オフライン）', () => {
    app = load()
    const { win } = app
    win.deleteReport('f2')
    expect(win.getNMReports().map((r) => r._fsId ?? 'local')).toEqual(['f5', 'f1', 'f4', 'f3', 'local', 'f7'])
  })

  it('全件削除は端末内も空にする', () => {
    app = load()
    const { win } = app
    win.clearReports()
    expect(win.getNMReports()).toEqual([])
  })
})

describe('記録タブのヒヤリハットページ', () => {
  it('今年度の承認済み・今月・グッドの件数を出し、グラフは承認済みだけで集計する', () => {
    app = load()
    const { win, doc } = app
    win.renderNMAnalysis()
    expect(doc.getElementById('d-nm-actual').textContent).toBe('2')
    expect(doc.getElementById('d-nm-month').textContent).toBe('1')
    expect(doc.getElementById('d-nm-good').textContent).toBe('1')
    const locs = [...doc.querySelectorAll('#chart-loc .hbar-label')].map((e) => e.textContent).sort()
    expect(locs).toEqual(['第一工場', '第三倉庫', '第二倉庫'])
  })

  it('承認済みの報告を新しい順に一覧し、グッドの chip を付ける。報告者名は出さない', () => {
    app = load()
    const { win, doc } = app
    win.renderNMAnalysis()
    const items = [...doc.querySelectorAll('#nm-approved-list .nm-approved-item')]
    expect(items.length).toBe(3)
    expect(items[0].textContent).toContain('手を挟みそうになった')
    expect(items[0].textContent).toContain('カバーを付ける')
    expect(items[0].textContent).toContain('製造部')
    expect(items[0].textContent).toContain('グッド')
    expect(items[1].textContent).toContain('床が濡れていた')
    expect(items[1].textContent).not.toContain('グッド')
    expect(items[2].textContent).toContain('前年度の報告')
    const slide = doc.getElementById('slide-nm-analysis').textContent
    for (const name of ['山田 太郎', '佐藤 花子', '鈴木 一郎', '前年度 さん']) expect(slide).not.toContain(name)
    expect(slide).not.toContain('承認待ちの報告')
    expect(slide).not.toContain('差し戻した報告')
    expect(slide).toContain('報告者の名前は表示しません')
  })

  it('一覧の文字はエスケープする', () => {
    const reports = [{ _fsId: 'x', submittedAt: '2026-12-01T00:00:00Z', dt: '2026-12-01T09:00', loc: '<img src=x onerror=alert(1)>', type: '<b>t</b>', dept: '"d"', desc: '<script>bad()</script>', comment: '<i>c</i>', status: 'approved', photos: [] }]
    app = load({ reports })
    const { win, doc } = app
    win.renderNMAnalysis()
    const box = doc.getElementById('nm-approved-list')
    expect(box.querySelector('img[src="x"]')).toBe(null)
    expect(box.querySelector('script')).toBe(null)
    expect(box.querySelector('b')).toBe(null)
    expect(box.querySelector('i')).toBe(null)
    expect(box.textContent).toContain('<img src=x onerror=alert(1)>')
  })

  it('承認済みが無いときは一覧に「まだありません」を出す', () => {
    app = load({ reports: fixture().filter((r) => r.status !== 'approved') })
    const { win, doc } = app
    win.renderNMAnalysis()
    expect(doc.querySelectorAll('#nm-approved-list .nm-approved-item').length).toBe(0)
    expect(doc.getElementById('nm-approved-list').textContent).toContain('まだありません')
    expect(doc.getElementById('d-nm-actual').textContent).toBe('0')
  })
})

describe('件数をそろえる箇所', () => {
  it('記録タブハブの件数は承認済みの件数', () => {
    app = load()
    expect(app.win.recordStatus('slide-nm-analysis')).toContain('3')
    expect(app.win.recordStatus('slide-nm-analysis')).not.toContain('7')
  })

  it('無災害記録スライドの比較は承認済みの件数で行う', () => {
    app = load()
    const { win, doc } = app
    win.D.nearmiss = 3
    win.renderDisplay()
    const ind = doc.querySelector('#d-stats .sync-indicator')
    expect(ind.classList.contains('ok')).toBe(true)
    expect(ind.textContent).toContain('承認済み')
    expect(ind.textContent).toContain('3')
  })
})

describe('CSV と月次チェック', () => {
  it('exportCSV("nm") は getNMReports を読み、実際のフィールドと状態・グッドを出す', () => {
    app = load()
    const { win } = app
    const spy = vi.fn()
    win.downloadCSV = spy
    win.exportCSV('nm')
    expect(spy).toHaveBeenCalledTimes(1)
    const rows = spy.mock.calls[0][1]
    expect(rows[0]).toEqual(['報告日時', '発生場所', '種別', '状況・内容', '改善提案・対策', '報告者', '部門', '状態', 'グッド'])
    expect(rows.length).toBe(8)
    const f1 = rows.find((r) => r[3] === '手を挟みそうになった')
    expect(f1).toEqual(['2026-12-01T09:00', '第一工場', '挟まれ', '手を挟みそうになった', 'カバーを付ける', '山田 太郎', '製造部', '承認済み', 'グッド'])
    const f5 = rows.find((r) => r[3] === '以前の報告')
    expect(f5[7]).toBe('承認待ち')
    expect(f5[8]).toBe('')
    expect(rows.find((r) => r[3] === '差し戻した報告')[7]).toBe('差し戻し')
  })

  it('autoCheckMonth のヒヤリハット入力済は、承認の状態に関係なく提出があれば true', () => {
    app = load({ reports: [{ _fsId: 'a', dt: '2026-10-05T09:00', status: 'returned', desc: 'x' }, { dt: '2026-11-05T09:00', desc: 'y' }] })
    const { win } = app
    expect(win.autoCheckMonth(10).ヒヤリハット入力済).toBe(true)
    expect(win.autoCheckMonth(11).ヒヤリハット入力済).toBe(true)
    expect(win.autoCheckMonth(9).ヒヤリハット入力済).toBe(false)
  })
})

describe('コードレビューの指摘（通信まわり・安全性）', () => {
  it('Firestore の更新が時間内に終わらなければ（オフライン）、元に戻して知らせる', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      app = load({ beforeParse: fakeFS({ fsUpdateNMReport: () => new Promise(() => {}) }) })
      const { win } = app
      const p = win.setNMStatus('f3', 'approved')
      expect(find(win, 'f3').status).toBe('approved')
      await vi.advanceTimersByTimeAsync(win.eval('NM_UPDATE_TIMEOUT_MS') + 10)
      expect(await p).toBe(false)
      expect(find(win, 'f3').status).toBe('pending')
    } finally {
      vi.useRealTimers()
    }
  })

  it('一覧の取得に失敗（null）したときは、端末の報告を消さない', async () => {
    app = load({ beforeParse: fakeFS({ fsGetNMReports: () => Promise.resolve(null) }) })
    const { win } = app
    const before = win.getNMReports().length
    win.refreshNMReports()
    await flush()
    await flush()
    expect(win.getNMReports().length).toBe(before)
    expect(stored(win).length).toBe(before)
  })

  it('あとから届いた古い取得結果で、新しい取得結果を上書きしない', async () => {
    const resolvers = []
    app = load({ beforeParse: fakeFS({ fsGetNMReports: () => new Promise((r) => resolvers.push(r)) }) })
    const { win } = app
    resolvers.length = 0
    win.refreshNMReports()
    win.refreshNMReports()
    resolvers[1]([{ _fsId: 'new', submittedAt: '2026-12-10T00:00:00.000Z', desc: '新しい', status: 'pending' }])
    await flush()
    resolvers[0]([{ _fsId: 'old', submittedAt: '2026-12-01T00:00:00.000Z', desc: '古い', status: 'pending' }])
    await flush()
    expect(win.getNMReports().map((r) => r._fsId)).toEqual(['new'])
  })

  it('想定外の status は承認待ちとして扱い、受信箱に出す', () => {
    app = load({ reports: [{ _fsId: 'x1', submittedAt: '2026-12-01T00:00:00.000Z', desc: '変な状態', status: 'weird' }] })
    const { win, doc } = app
    expect(win.nmStatus({ status: 'weird' })).toBe('pending')
    win.renderNMReports()
    expect(cardOf(doc, 'x1')).toBeTruthy()
  })

  it('写真の URL が https: / data:image 以外なら表示しない（javascript: など）', () => {
    app = load()
    const { win } = app
    const html = win._nmPhotoHtml({ photoUrls: ['javascript:alert(1)', 'https://example.test/a.jpg'] })
    expect(html).not.toContain('javascript:')
    expect(html).toContain('https://example.test/a.jpg')
    expect(win._nmPhotoHtml({ photos: ['data:image/jpeg;base64,AAAA'] })).toContain('data:image/jpeg')
  })

  it('dt が文字列でなくても記録タブの一覧を描ける', () => {
    app = load({ reports: [{ _fsId: 'n1', submittedAt: '2026-12-01T00:00:00.000Z', dt: 20261201, desc: '数値の日時', status: 'approved' }] })
    const { win, doc } = app
    expect(() => win.renderNMAnalysis()).not.toThrow()
    expect(doc.getElementById('nm-approved-list').textContent).toContain('数値の日時')
  })

  it('削除は Firestore の報告を消せてから写真を消す', async () => {
    const order = []
    app = load({
      reports: [{ _fsId: 'd1', submittedAt: '2026-12-01T00:00:00.000Z', desc: '写真つき', photoUrls: ['https://example.test/p.jpg'], status: 'pending' }],
      beforeParse: fakeFS({
        fsDeleteNMReport: () => { order.push('doc'); return Promise.resolve() },
        fsDeletePhotos: () => { order.push('photo') },
      }),
    })
    const { win } = app
    win.confirm = () => true
    win.deleteReport('d1')
    await flush()
    await flush()
    expect(order).toEqual(['doc', 'photo'])
  })
})

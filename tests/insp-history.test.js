// 過去の点検記録と写真（v180）のテスト
import { describe, it, expect, afterEach } from 'vitest'
import { loadApp } from './helpers/loadApp.js'

let app
afterEach(() => app?.close())

const NOW = '2026-12-24T03:00:00Z' // 日本時間 12:00
const PHOTO = 'data:image/jpeg;base64,AAAA'
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }

// 旧形式（safety/main に入っている）履歴
const legacy = () => [
  { date: '2026-12-18', equipName: 'フォークリフト②', reporter: '山田 太郎', dept: '製造部', inspType: '始業前点検', yearMonth: '2026-12',
    items: [{ label: '異音', result: '異常' }], overallStatus: '異常あり', comment: '走行中に異音' },
  { date: '2026-10-08', equipName: 'プレス機', reporter: '佐藤 花子', dept: '製造部', inspType: '月次点検', yearMonth: '2026-10',
    items: [{ label: 'ボルト', result: '正常' }], overallStatus: '正常', comment: '' },
]

// Firestore / Storage の代わり
const fakeFS = (win, over = {}) => {
  const db = (win.__db = win.__db ?? {})
  win.__uploads = []
  win.__saved = []
  win.FS = {
    fsSave: (d) => { win.__saved.push(JSON.stringify(d)); return Promise.resolve() },
    fsLoad: () => Promise.resolve(null),
    fsUploadPhoto: (data, i, folder) => {
      win.__uploads.push([data, folder])
      return Promise.resolve('https://example.test/' + folder + '/' + win.__uploads.length + '.jpg')
    },
    // 本物と同じく、写真は足すだけ（既にある写真は消さない）
    fsSaveInspRecord: (id, rec) => {
      const r = JSON.parse(JSON.stringify(rec))
      db[id] = { ...db[id], ...r, photoUrls: [...new Set([...(db[id]?.photoUrls || []), ...r.photoUrls])] }
      return Promise.resolve()
    },
    fsGetInspRecord: (id) => Promise.resolve(db[id] ? { ...db[id], id } : null),
    fsAddInspRecordPhotos: (id, urls, base) => {
      db[id] = { ...(base || {}), ...db[id], photoUrls: [...(db[id]?.photoUrls || []), ...urls] }
      return Promise.resolve()
    },
    fsGetInspRecords: ({ yearMonth, abnormalOnly } = {}) => Promise.resolve(Object.entries(db)
      .map(([id, r]) => ({ ...r, id }))
      .filter((r) => (!yearMonth || r.yearMonth === yearMonth) && (!abnormalOnly || r.overallStatus === '異常あり'))),
    ...over,
  }
  return db
}
const load = (opts = {}) => {
  app = loadApp({ now: NOW, ...opts })
  const { win } = app
  win.D.inspectionHistory = opts.legacy ?? []
  return app
}
const open = (win, i = 0) => {
  win.D.inspections[i].dailyCheckpoints = ['ブレーキ']
  win.D.inspections[i].monthlyCheckpoints = ['ボルト']
  win.openInspFor(i, 'daily')
}
const submitNg = async (win, photos = [PHOTO], comment = '亀裂あり') => {
  open(win)
  win.setTabCpState('daily', 0, 'ng')
  win.document.getElementById('insp-comment').value = comment
  app.get('inspPhotos').push(...photos)
  await win.submitInsp()
}
const pending = (win) => JSON.parse(win.localStorage.getItem('insp_pending') || '[]')

describe('点検の保存', () => {
  it('異常の写真を Storage に送り、記録に URL を残す。safety/main に base64 は入らない', async () => {
    const { win } = load()
    const db = fakeFS(win)
    await submitNg(win, [PHOTO, PHOTO])
    const recs = Object.values(db)
    expect(recs).toHaveLength(1)
    expect(recs[0]).toMatchObject({ overallStatus: '異常あり', comment: '亀裂あり', yearMonth: '2026-12', date: '2026-12-24' })
    expect(recs[0].photoUrls).toHaveLength(2)
    expect(win.__uploads.every(([, f]) => f === 'inspPhotos')).toBe(true)
    expect(win.__saved.join('')).not.toContain('base64')
    expect(pending(win)).toEqual([])
    expect(win.D.inspections[0].photoUrls).toEqual(recs[0].photoUrls)
    expect(win.document.getElementById('insp-success').classList.contains('show')).toBe(true)
  })

  it('次に正常で点検しても、過去の異常のコメントと写真は残る', async () => {
    const { win } = load()
    fakeFS(win)
    await submitNg(win)
    win.closeInspModal()
    open(win)
    expect(app.get('inspPhotos')).toHaveLength(0) // 前回の写真を引き継がない
    win.setTabCpState('daily', 0, 'ok')
    await win.submitInsp()
    await win.loadInspRecords({ yearMonth: '2026-12' })
    const h = win.getInspHistory({ yearMonth: '2026-12' })
    expect(h.map((r) => r.overallStatus).sort()).toEqual(['正常', '異常あり'].sort())
    expect(h.find((r) => r.overallStatus === '異常あり')).toMatchObject({ comment: '亀裂あり' })
    expect(win.D.inspections[0].photoUrls).toEqual([])
  })

  it('3S だけ NG でも異常として記録し、コメントが必須', async () => {
    const { win } = load()
    const db = fakeFS(win)
    open(win)
    win.set3sState(1, 'ng')
    await win.submitInsp()
    expect(Object.keys(db)).toHaveLength(0)
    win.document.getElementById('insp-comment').value = '工具が出しっぱなし'
    app.get('inspPhotos').push(PHOTO)
    await win.submitInsp()
    const r = Object.values(db)[0]
    expect(r.overallStatus).toBe('異常あり')
    expect(r.items).toContainEqual({ label: '3S-整頓', result: '異常' })
    expect(win.computeDailyStatus(win.D.inspections).abn).toBe(1)
  })

  it('履歴の日付は入力した点検日', async () => {
    const { win } = load()
    const db = fakeFS(win)
    open(win)
    win.document.getElementById('insp-date').value = '2026-11-30'
    await win.submitInsp()
    expect(Object.values(db)[0]).toMatchObject({ date: '2026-11-30', yearMonth: '2026-11' })
  })

  it('前の設備で付けた異常が、別の設備の点検に混ざらない', async () => {
    const { win } = load()
    const db = fakeFS(win)
    open(win)
    win.setTabCpState('daily', 0, 'ng')
    win.closeInspModal()
    win.D.inspections[1].dailyCheckpoints = []
    win.D.inspections[1].monthlyCheckpoints = ['ボルト']
    win.openInspFor(1, 'monthly')
    win.setTabCpState('monthly', 0, 'ok')
    await win.submitInsp()
    expect(Object.values(db)[0].overallStatus).toBe('正常')
  })
})

describe('送信待ち', () => {
  it('送れなかった記録と写真は端末に残り、再送しても重複しない', async () => {
    const { win } = load()
    const db = fakeFS(win, { fsUploadPhoto: () => Promise.resolve(null) })
    await submitNg(win)
    expect(Object.keys(db)).toHaveLength(0)
    expect(pending(win)).toHaveLength(1)
    expect(win.getInspHistory({})[0]).toMatchObject({ pending: true, comment: '亀裂あり' })
    expect(win.document.getElementById('lbl-savedmsg').textContent).toContain('送信待ち')
    fakeFS(win)
    await Promise.all([win.flushInspPending(), win.flushInspPending()])
    await win.flushInspPending()
    expect(Object.keys(db)).toHaveLength(1)
    expect(win.__uploads).toHaveLength(1)
    expect(pending(win)).toEqual([])
  })

  it('途中まで送れた写真は、再送のときに送り直さない', async () => {
    const { win } = load()
    let n = 0
    const db = fakeFS(win, { fsUploadPhoto: () => Promise.resolve(++n === 1 ? 'https://example.test/first.jpg' : null) })
    await submitNg(win, [PHOTO, PHOTO])
    expect(pending(win)[0].photos).toEqual(['https://example.test/first.jpg', PHOTO])
    fakeFS(win)
    await win.flushInspPending()
    expect(win.__uploads).toHaveLength(1)
    expect(Object.values(db)[0].photoUrls[0]).toBe('https://example.test/first.jpg')
  })

  it('クラウドにも端末にも保存できないときは、入力を閉じずに知らせる', async () => {
    const { win } = load()
    fakeFS(win, { fsUploadPhoto: () => Promise.resolve(null) })
    const orig = win.Storage.prototype.setItem
    win.Storage.prototype.setItem = function (k, v) {
      if (k === 'insp_pending') throw new Error('quota')
      return orig.call(this, k, v)
    }
    const msgs = []
    win.alert = (m) => msgs.push(m)
    await submitNg(win)
    expect(msgs.join('')).toContain('保存できません')
    expect(win.document.getElementById('insp-success').classList.contains('show')).toBe(false)
    expect(win.document.getElementById('insp-detail-section').style.display).toBe('')
    expect(app.get('inspPhotos')).toHaveLength(1)
    expect(win.getInspHistory({})).toEqual([])
  })
})

describe('点検履歴ページ', () => {
  const page = (doc) => doc.getElementById('ih-list')

  it('記録タブから開け、今月分を新しい順に出す。旧形式の履歴も載る', async () => {
    const { win, doc } = load({ legacy: legacy() })
    const db = fakeFS(win)
    db.a = { date: '2026-12-20', yearMonth: '2026-12', equipName: 'プレス機', inspType: '始業前点検', overallStatus: '正常', items: [], photoUrls: [] }
    win.location.hash = '#/p/insp-history'
    win.renderRoute()
    await flush()
    expect(doc.querySelector('#slides > .slide.active').id).toBe('slide-insp-history')
    expect(win.recordPages()).toContain('slide-insp-history')
    const names = [...page(doc).querySelectorAll('.ih-name')].map((e) => e.textContent)
    expect(names).toEqual(['プレス機', 'フォークリフト②'])
  })

  it('月・設備・種別・異常だけ（全期間）で絞り込む', async () => {
    const { win, doc } = load({ legacy: legacy() })
    const db = fakeFS(win)
    db.old = { date: '2026-03-01', yearMonth: '2026-03', equipName: 'プレス機', inspType: '月次点検', overallStatus: '異常あり', comment: '古い異常', items: [], photoUrls: [] }
    await win.openInspHistory()
    await flush()
    win.moveInspHistoryMonth(-2)
    await flush()
    expect(page(doc).textContent).toContain('プレス機')
    expect(page(doc).textContent).not.toContain('フォークリフト②')
    win.setInspHistoryFilter('abnormalOnly', true)
    await flush()
    expect(page(doc).textContent).toContain('古い異常')
    expect(page(doc).textContent).toContain('走行中に異音')
    win.setInspHistoryFilter('equip', 'フォークリフト②')
    expect(page(doc).querySelectorAll('.ih-row')).toHaveLength(1)
    win.setInspHistoryFilter('type', '月次点検')
    expect(page(doc).querySelectorAll('.ih-row')).toHaveLength(0)
  })

  it('取得に失敗したら0件と見せず、もう一度ボタンを出す', async () => {
    const { win, doc } = load()
    fakeFS(win, { fsGetInspRecords: () => Promise.reject(new Error('denied')) })
    await win.openInspHistory()
    await flush()
    const err = doc.getElementById('ih-error')
    expect(err.hidden).toBe(false)
    expect(err.querySelector('button').textContent).toContain('もう一度')
    expect(page(doc).textContent).not.toContain('点検記録はありません')
    expect(doc.getElementById('ih-count').textContent).not.toContain('0件')
    fakeFS(win)
    err.querySelector('button').click()
    await flush()
    expect(err.hidden).toBe(true)
    expect(page(doc).textContent).toContain('点検記録はありません')
  })

  it('月を続けて切り替えたとき、遅れて届いた古い結果で画面を上書きしない', async () => {
    const { win, doc } = load()
    const wait = []
    fakeFS(win, { fsGetInspRecords: () => new Promise((res, rej) => wait.push({ res, rej })) })
    win.openInspHistory()
    await flush()
    win.moveInspHistoryMonth(-1)
    wait.at(-1).res([])
    await flush()
    wait[0].rej(new Error('late'))
    await flush()
    expect(doc.getElementById('ih-month').textContent).toBe('2026年11月')
    expect(doc.getElementById('ih-error').hidden).toBe(true)
  })

  it('詳細で項目ごとの結果・コメント・写真を見られ、写真を拡大できる', async () => {
    const { win, doc } = load()
    const db = fakeFS(win)
    db.a = { date: '2026-12-20', yearMonth: '2026-12', equipName: 'プレス機', reporter: '山田', dept: '製造部', inspType: '始業前点検',
      overallStatus: '異常あり', comment: '<b>油もれ</b>', items: [{ label: '油もれ<i>', result: '異常' }],
      photoUrls: ['https://example.test/1.jpg', 'javascript:alert(1)', 'https://example.test/2.jpg'] }
    await win.openInspHistory()
    await flush()
    page(doc).querySelector('.ih-row').click()
    const sheet = doc.getElementById('insp-record-modal')
    expect(sheet.classList.contains('is-open')).toBe(true)
    expect(sheet.querySelector('b, i')).toBeNull()
    expect(sheet.textContent).toContain('<b>油もれ</b>')
    const btns = sheet.querySelectorAll('.ph-btn')
    expect(btns).toHaveLength(2)
    expect(doc.body.innerHTML).not.toContain('src="javascript:')
    btns[1].click()
    const v = doc.getElementById('photo-viewer')
    expect(v.classList.contains('is-open')).toBe(true)
    expect(doc.getElementById('pv-img').src).toBe('https://example.test/2.jpg')
    expect(doc.getElementById('pv-count').textContent).toBe('2 / 2')
    win.movePhotoViewer(-1)
    expect(doc.getElementById('pv-img').src).toBe('https://example.test/1.jpg')
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(v.classList.contains('is-open')).toBe(false)
    expect(sheet.classList.contains('is-open')).toBe(true)
  })

  it('設備カードの［履歴］はその設備で絞り込み、カードを押すと今までどおり入力が開く', async () => {
    const { win, doc } = load()
    fakeFS(win)
    win.renderDisplay()
    win.renderDailyList()
    win.renderMonthlyInsp()
    for (const id of ['slide-insp', 'slide-daily', 'slide-monthly']) {
      expect(doc.querySelector(`#${id} .ih-link`)).not.toBeNull()
      expect(doc.querySelector(`#${id} .ic-hist`)).not.toBeNull()
    }
    doc.querySelectorAll('#d-insp .ic-hist')[1].click()
    await flush()
    expect(win.location.hash).toBe('#/p/insp-history')
    expect(doc.getElementById('ih-equip').value).toBe(win.D.inspections[1].name)
    doc.querySelector('#d-insp .ic-open').click()
    expect(doc.getElementById('insp-modal').classList.contains('is-open')).toBe(true)
  })

  it('掲示モードの自動送りと固定ページの選択肢に出ない', () => {
    const { win, doc } = load({ search: '?kiosk=1' })
    const i = win.slideIndexOf('slide-insp-history')
    win.goTo(i - 1)
    win.goTo(i)
    expect(app.get('cur')).toBe(i + 1)
    win.goTo(i) // 戻る
    expect(app.get('cur')).toBe(i - 1)
    const sel = doc.createElement('select')
    win.fillPinPageOptions(sel)
    expect(sel.innerHTML).not.toContain('slide-insp-history')
  })
})

describe('過去の記録に写真を追加', () => {
  it('旧形式の記録に追加しても二重に出ず、次も同じ記録に足される', async () => {
    const { win } = load({ legacy: legacy() })
    const db = fakeFS(win)
    const rec = win.getInspHistory({ abnormalOnly: true })[0]
    expect(await win.addInspRecordPhotos(rec.id, [PHOTO])).toBe(true)
    let h = win.getInspHistory({ yearMonth: '2026-12' })
    expect(h).toHaveLength(1)
    expect(h[0]).toMatchObject({ id: rec.id, comment: '走行中に異音' })
    expect(h[0].photoUrls).toHaveLength(1)
    expect(db[rec.id]).toMatchObject({ equipName: 'フォークリフト②', yearMonth: '2026-12' })
    await win.addInspRecordPhotos(rec.id, [PHOTO])
    h = win.getInspHistory({ yearMonth: '2026-12' })
    expect(h[0].photoUrls).toHaveLength(2)
  })

  it('合計4枚まで。失敗したら知らせて、記録は変えない', async () => {
    const { win } = load({ legacy: legacy() })
    fakeFS(win)
    const rec = win.getInspHistory({ abnormalOnly: true })[0]
    await win.addInspRecordPhotos(rec.id, [PHOTO, PHOTO, PHOTO])
    expect(await win.addInspRecordPhotos(rec.id, [PHOTO, PHOTO])).toBe(false)
    expect(win.getInspHistory({ abnormalOnly: true })[0].photoUrls).toHaveLength(3)
    win.FS.fsUploadPhoto = () => Promise.resolve(null)
    expect(await win.addInspRecordPhotos(rec.id, [PHOTO])).toBe(false)
    expect(win.getInspHistory({ abnormalOnly: true })[0].photoUrls).toHaveLength(3)
  })
})

describe('写真の選択', () => {
  it('4枚を超えた分は入れずに知らせる', async () => {
    const { win } = load()
    win.compressImage = (d) => Promise.resolve(d)
    const msgs = []
    win.alert = (m) => msgs.push(m)
    open(win)
    const files = Array.from({ length: 6 }, (_, i) => new win.File(['x'], i + '.jpg', { type: 'image/jpeg' }))
    await win.handleInspPhoto(files)
    expect(app.get('inspPhotos')).toHaveLength(4)
    expect(msgs.join('')).toContain('4枚まで')
    win.document.querySelector('#insp-photo-preview .nm-preview-del').click()
    expect(app.get('inspPhotos')).toHaveLength(3)
  })
})

describe('CSV', () => {
  const capture = (win) => {
    const out = []
    win.downloadCSV = (name, rows) => out.push([name, rows])
    return out
  }
  it('旧形式と新しい記録の全期間を、写真URLつきで出す', async () => {
    const { win } = load({ legacy: legacy() })
    const db = fakeFS(win)
    db.a = { date: '2026-12-20', yearMonth: '2026-12', equipName: 'プレス機', inspType: '月次点検', overallStatus: '異常あり', comment: 'c',
      items: [{ label: 'x', result: '異常' }], photoUrls: ['https://example.test/1.jpg'] }
    const out = capture(win)
    await win.exportCSV('insp')
    await win.exportCSV('insp_monthly')
    expect(out[0][1][0].at(-1)).toBe('写真URL')
    expect(out[0][1].slice(1).map((r) => r[0])).toEqual(['2026-10-08', '2026-12-18', '2026-12-20'])
    expect(out[0][1].at(-1).at(-1)).toBe('https://example.test/1.jpg')
    expect(out[1][1]).toHaveLength(3)
  })
  it('取得に失敗したら、欠けた CSV を出さない', async () => {
    const { win } = load({ legacy: legacy() })
    fakeFS(win, { fsGetInspRecords: () => Promise.reject(new Error('x')) })
    const out = capture(win)
    const msgs = []
    win.alert = (m) => msgs.push(m)
    await win.exportCSV('insp')
    expect(out).toEqual([])
    expect(msgs).toHaveLength(1)
  })
})

describe('設備の状態の引き継ぎ', () => {
  it('再読み込みしても写真の URL が残る', () => {
    app = loadApp({ now: NOW })
    const saved = JSON.parse(JSON.stringify(app.win.D))
    Object.assign(saved.inspections[0], { status: 'warn', photoUrls: ['https://example.test/1.jpg'], lastRecordId: 'r1' })
    app.close()
    app = loadApp({ now: NOW, localStorage: { safety_data_v93: JSON.stringify(saved) } })
    expect(app.win.D.inspections[0]).toMatchObject({ photoUrls: ['https://example.test/1.jpg'], lastRecordId: 'r1' })
    expect(app.doc.querySelector('#d-insp .ic-photo-thumb img').src).toBe('https://example.test/1.jpg')
  })
})

describe('起動直後', () => {
  it('Firebase の準備ができる前に開いても失敗と見せず、準備ができたら読み込む', async () => {
    const { win, doc } = load()
    await win.openInspHistory()
    await flush()
    expect(doc.getElementById('ih-error').hidden).toBe(true)
    expect(doc.getElementById('ih-count').textContent).toContain('読み込み中')
    const db = fakeFS(win)
    db.a = { date: '2026-12-20', yearMonth: '2026-12', equipName: 'プレス機', inspType: '始業前点検', overallStatus: '正常', items: [], photoUrls: [] }
    doc.dispatchEvent(new win.Event('fs-ready'))
    await flush()
    expect(doc.querySelectorAll('.ih-row')).toHaveLength(1)
  })
})

describe('レビューで見つかった、記録や写真が失われる経路', () => {
  const entry = (id, photos = []) => ({ id, photos, record: { date: '2026-12-24', yearMonth: '2026-12', equipName: 'プレス機',
    inspType: '始業前点検', items: [], overallStatus: '異常あり', comment: id, submittedAt: '2026-12-24T01:00:00Z' } })
  const setPending = (win, list) => win.localStorage.setItem('insp_pending', JSON.stringify(list))

  it('再送の途中で送信待ちの記録に足した写真が消えない', async () => {
    const { win } = load()
    let release
    const db = fakeFS(win)
    const save = win.FS.fsSaveInspRecord
    win.FS.fsSaveInspRecord = async (id, rec) => {
      if (id === 'e1') await new Promise((r) => { release = r })
      return save(id, rec)
    }
    setPending(win, [entry('e1'), entry('e2', ['https://example.test/old.jpg'])])
    const first = win.flushInspPending()
    await flush()
    const adding = win.addInspRecordPhotos('e2', [PHOTO])
    await flush()
    release()
    await Promise.all([first, adding])
    expect(db.e2.photoUrls).toHaveLength(2)
    expect(pending(win)).toEqual([])
  })

  it('別のタブが送り終えた記録を、古い一覧から送り直さない', async () => {
    const { win } = load()
    const sent = []
    fakeFS(win, { fsSaveInspRecord: async (id) => { sent.push(id); setPending(win, []) } })
    setPending(win, [entry('e1'), entry('e2')])
    await win.flushInspPending()
    expect(sent).toEqual(['e1'])
  })

  it('遅れて終わった送信が、設備カードを前の点検結果に戻さない', async () => {
    const { win } = load()
    let release
    fakeFS(win, { fsUploadPhoto: () => new Promise((r) => { release = () => r('https://example.test/1.jpg') }) })
    const first = submitNg(win)
    await flush()
    win.closeInspModal()
    open(win)
    win.setTabCpState('daily', 0, 'ok')
    await win.submitInsp()
    expect(win.D.inspections[0].status).toBe('ok')
    release()
    await first
    expect(win.D.inspections[0]).toMatchObject({ status: 'ok', comment: '', photoUrls: [] })
  })

  it('後から送れた写真を、別の端末の設備カードにも出す', async () => {
    const { win, doc } = load()
    const db = fakeFS(win)
    db.r1 = { ...entry('r1').record, photoUrls: ['https://example.test/late.jpg'] }
    Object.assign(win.D.inspections[0], { status: 'warn', comment: '亀裂', lastRecordId: 'r1', photoUrls: [], lastInspectedDate: '2026-12-24', lastDailyCpState: ['ng'] })
    await win.loadCardInspRecords()
    expect(doc.querySelector('#d-insp .ic-photo-thumb img').src).toBe('https://example.test/late.jpg')
    expect(win.__saved).toEqual([]) // 表示のためだけに safety/main を書き換えない
  })

  it('端末の容量がいっぱいでも、クラウドへの保存は行う', () => {
    const { win } = load()
    fakeFS(win)
    win.Storage.prototype.setItem = () => { throw new Error('QuotaExceededError') }
    win.persist()
    expect(win.__saved).toHaveLength(1)
  })

  it('写真の読み込みが終わる前は保存しない', async () => {
    const { win } = load()
    const db = fakeFS(win)
    const msgs = []
    win.alert = (m) => msgs.push(m)
    let done
    win.compressImage = () => new Promise((r) => { done = () => r(PHOTO) })
    open(win)
    win.setTabCpState('daily', 0, 'ng')
    win.document.getElementById('insp-comment').value = '亀裂'
    app.get('inspPhotos').push(PHOTO)
    const adding = win.handleInspPhoto([new win.File(['x'], 'a.jpg', { type: 'image/jpeg' })])
    await new Promise((r) => setTimeout(r, 50))
    await win.submitInsp()
    expect(msgs.join()).toContain('読み込み中')
    expect(Object.keys(db)).toHaveLength(0)
    done()
    await adding
    await win.submitInsp()
    expect(Object.values(db)[0].photoUrls).toHaveLength(2)
  })

  it('写真の追加をやり直しても、同じ写真を二重に送らない', async () => {
    const { win } = load()
    const db = fakeFS(win)
    db.r1 = { ...entry('r1').record, photoUrls: [] }
    await win.loadInspRecords({})
    const add = win.FS.fsAddInspRecordPhotos
    win.FS.fsAddInspRecordPhotos = async (...a) => { await add(...a); throw new Error('timeout') } // 実は届いていた
    win.alert = () => {}
    expect(await win.addInspRecordPhotos('r1', [PHOTO])).toBe(false)
    win.FS.fsAddInspRecordPhotos = add
    expect(await win.addInspRecordPhotos('r1', [PHOTO])).toBe(true)
    expect(win.__uploads).toHaveLength(1)
  })
})

// 安全巡視の写真と、過去の巡視の詳細（v180）のテスト
import { describe, it, expect, afterEach } from 'vitest'
import { loadApp } from './helpers/loadApp.js'

let app
afterEach(() => app?.close())

const PHOTO = 'data:image/jpeg;base64,AAAA'
const withFS = (win, upload) => {
  win.__saved = []
  win.__folders = []
  win.FS = {
    fsSave: (d) => { win.__saved.push(JSON.stringify(d)); return Promise.resolve() },
    fsUploadPhoto: upload ?? ((d, i, folder) => {
      win.__folders.push(folder)
      return Promise.resolve('https://example.test/p' + win.__folders.length + '.jpg')
    }),
  }
}
const report = (n, extra = {}) => ({ id: 'pr' + n, date: '2026-12-' + String(n).padStart(2, '0'), reporter: '田中', area: '工場' + n, overall: '',
  items: [{ category: '通路', item: '通路に物がない', result: 'ng', comment: '箱' + n }], photos: [], ...extra })

describe('巡視の写真', () => {
  it('写真を Storage に送り、URL だけを保存する', async () => {
    app = loadApp()
    const { win } = app
    withFS(win)
    win.openPatrolModal()
    app.get('patrolPhotosB64').push(PHOTO, PHOTO)
    await win.savePatrol()
    const rep = win.D.patrolReports.at(-1)
    expect(rep.photoUrls).toHaveLength(2)
    expect(win.__folders).toEqual(['patrolPhotos', 'patrolPhotos'])
    expect(win.__saved.join('')).not.toContain('base64')
    expect(win.__saved.at(-1)).toContain('https://example.test/p1.jpg')
    expect(app.doc.getElementById('patrol-modal').classList.contains('is-open')).toBe(false)
  })

  it('送れなかったら入力を閉じず、記録も増やさない', async () => {
    app = loadApp()
    const { win } = app
    withFS(win, () => Promise.resolve(null))
    const before = (win.D.patrolReports || []).length
    win.openPatrolModal()
    app.get('patrolPhotosB64').push(PHOTO)
    const msgs = []
    win.alert = (m) => msgs.push(m)
    await win.savePatrol()
    expect(msgs).toHaveLength(1)
    expect((win.D.patrolReports || []).length).toBe(before)
    expect(app.doc.getElementById('patrol-modal').classList.contains('is-open')).toBe(true)
    expect(app.doc.querySelector('#patrol-modal .sheet-btn-primary').disabled).toBe(false)
  })

  it('改善写真も URL で保存し、送信中に並びが変わっても同じ巡視に付ける', async () => {
    app = loadApp()
    const { win } = app
    win.D.patrolReports = [report(1), report(2)]
    withFS(win, async () => {
      win.D.patrolReports = [report(9), report(1), report(2)] // 別の端末の更新が届いた
      return 'https://example.test/after.jpg'
    })
    win.openImprovementModal(1, 0)
    app.get('improvementPhotos').push(PHOTO)
    await win.saveImprovement()
    const it2 = win.D.patrolReports.find((r) => r.id === 'pr2').items[0]
    expect(it2).toMatchObject({ resolved: true, improvementPhotoUrls: ['https://example.test/after.jpg'] })
    expect(win.D.patrolReports[1].items[0].resolved).toBeUndefined()
    expect(win.__saved.join('')).not.toContain('base64')
  })

  it('旧データの改善写真（base64）が残っていても safety/main に送らない', () => {
    app = loadApp()
    const { win } = app
    withFS(win)
    win.D.patrolReports = [report(1)]
    win.D.patrolReports[0].items[0].improvementPhotos = [PHOTO]
    win.persist()
    expect(win.__saved.at(-1)).not.toContain('base64')
  })
})

describe('過去の巡視', () => {
  it('履歴から過去の巡視の詳細を開き、写真を見られる', () => {
    app = loadApp()
    const { win, doc } = app
    win.D.patrolReports = [report(1, { photoUrls: ['https://example.test/1.jpg', 'javascript:alert(1)'] }), report(2)]
    win.renderPatrolSlide()
    const rows = doc.querySelectorAll('#patrol-hist-list .patrol-hist-item')
    rows[1].click()
    const m = doc.getElementById('patrol-record-modal')
    expect(m.classList.contains('is-open')).toBe(true)
    expect(m.textContent).toContain('箱1')
    expect(m.querySelectorAll('.ph-btn')).toHaveLength(1)
    m.querySelector('.plt-improve-btn').click()
    expect(m.classList.contains('is-open')).toBe(false)
    expect(doc.getElementById('improvement-modal').classList.contains('is-open')).toBe(true)
  })

  it('8件を超える分は［もっと見る］で出す', () => {
    app = loadApp()
    const { win, doc } = app
    win.D.patrolReports = Array.from({ length: 12 }, (_, i) => report(i + 1))
    win.renderPatrolSlide()
    const count = () => doc.querySelectorAll('#patrol-hist-list .patrol-hist-item').length
    expect(count()).toBe(8)
    doc.querySelector('#patrol-hist-list .patrol-more').click()
    expect(count()).toBe(12)
    expect(doc.querySelector('#patrol-hist-list .patrol-more')).toBeNull()
  })
})

describe('ページを直接開いたとき', () => {
  it('後から届いたクラウドのデータで、開いているページを描き直す', async () => {
    app = loadApp({
      hash: '#/p/patrol',
      beforeParse: (win) => {
        win.FS_READY = true
        win.FS = {
          fsLoad: () => new Promise((r) => setTimeout(() => r({ patrolReports: [report(3)] }), 20)),
          fsSave: () => Promise.resolve(),
          fsGetNMReports: () => Promise.resolve([]),
        }
      },
    })
    await new Promise((r) => setTimeout(r, 200))
    expect(app.doc.getElementById('patrol-hist-list').textContent).toContain('工場3')
  })
})

describe('送信中の取り消しと表示の安全', () => {
  it('写真の送信中に閉じたら、巡視も改善報告も保存しない', async () => {
    app = loadApp()
    const { win } = app
    let release
    withFS(win, () => new Promise((r) => { release = () => r('https://example.test/x.jpg') }))
    win.D.patrolReports = [report(1)]
    win.openPatrolModal()
    app.get('patrolPhotosB64').push(PHOTO)
    const a = win.savePatrol()
    win.closePatrolModal()
    release()
    await a
    expect(win.D.patrolReports).toHaveLength(1)
    win.openImprovementModal(0, 0)
    app.get('improvementPhotos').push(PHOTO)
    const b = win.saveImprovement()
    win.closeImprovementModal()
    release()
    await b
    expect(win.D.patrolReports[0].items[0].resolved).toBeUndefined()
  })

  it('改善報告の指摘内容に HTML を差し込めない', () => {
    app = loadApp()
    const { win, doc } = app
    win.D.patrolReports = [report(1)]
    win.D.patrolReports[0].items[0].comment = '<img src=x>'
    win.openImprovementModal(0, 0)
    expect(doc.querySelector('#improvement-issue-label img')).toBeNull()
  })
})

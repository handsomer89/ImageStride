'use strict'

// This offline document receives only the decision API from the preload.
const byId = (key) => document.getElementById(key)
const tabs = [...document.querySelectorAll('[role=tab]')]
const panels = tabs.map((tab) => byId(tab.getAttribute('aria-controls')))
const smaller = byId('smaller')
const larger = byId('larger')
const consent = byId('consent')
const accept = byId('accept')
const decline = byId('decline')
const alertText = document.querySelector('[role=alert]')

function select(active) {
  tabs.forEach((tab, i) => {
    tab.setAttribute('aria-selected', String(i === active))
    tab.tabIndex = i === active ? 0 : -1
    panels[i].hidden = i !== active
  })
  tabs[active].focus()
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => select(i))
  tab.addEventListener('keydown', (event) => {
    const key = event.key
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return
    event.preventDefault()
    select(key === 'Home' ? 0 : key === 'End' ? 1 : 1 - i)
  })
})
let font = 16
function size(delta) {
  const active = panels.find((panel) => !panel.hidden)
  const ratio = active.scrollTop / Math.max(1, active.scrollHeight - active.clientHeight)
  font = Math.max(14, Math.min(24, font + delta))
  document.documentElement.style.setProperty('--size', font + 'px')
  active.scrollTop = ratio * (active.scrollHeight - active.clientHeight)
  smaller.disabled = font <= 14
  larger.disabled = font >= 24
}
larger.addEventListener('click', () => size(2))
smaller.addEventListener('click', () => size(-2))
consent.checked = false
consent.addEventListener('change', () => {
  accept.disabled = !consent.checked
})
let pending = false
async function decide(yes) {
  if (pending || (yes && !consent.checked)) return
  pending = true
  alertText.hidden = true
  consent.disabled = accept.disabled = decline.disabled = true
  try {
    if (await window.imageStrideAgreement.decide(yes)) return
    alertText.textContent = '无法保存同意记录。请检查本机用户目录的写入权限和可用空间，然后重试。'
  } catch {
    alertText.textContent = '无法确认选择。请关闭窗口后重新启动 ImageStride。'
  }
  pending = false
  consent.disabled = decline.disabled = false
  accept.disabled = !consent.checked
  alertText.hidden = false
}
accept.addEventListener('click', () => decide(true))
decline.addEventListener('click', () => decide(false))
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') decide(false)
})

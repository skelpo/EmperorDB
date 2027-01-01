// Without JavaScript the language links select their examples via :target.
const list = document.querySelector(".languages")
const tabs = Array.from(list.querySelectorAll("a"))
const panels = tabs.map(tab => document.getElementById(tab.hash.slice(1)))

function select(index) {
  tabs.forEach((tab, i) => {
    tab.setAttribute("aria-selected", String(i === index))
    tab.tabIndex = i === index ? 0 : -1
    panels[i].hidden = i !== index
  })
}

list.setAttribute("role", "tablist")
tabs.forEach((tab, i) => {
  tab.setAttribute("role", "tab")
  tab.setAttribute("aria-controls", panels[i].id)
  panels[i].setAttribute("role", "tabpanel")
  panels[i].setAttribute("aria-labelledby", tab.id)
  tab.addEventListener("click", event => {
    event.preventDefault()
    select(i)
  })
  tab.addEventListener("keydown", event => {
    const next = {
      ArrowRight: (i + 1) % tabs.length,
      ArrowLeft: (i + tabs.length - 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
      " ": i
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    select(next)
    tabs[next].focus()
  })
})
select(Math.max(0, tabs.findIndex(tab => tab.hash === location.hash)))

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { foldPreferences, type DevelopFold, type Expanded } from './foldState'

const preferences = foldPreferences(() => localStorage)
type Props = { projectId: string; children: ReactNode }
type Folds = { expanded: Expanded; setOpen: (group: DevelopFold, open: boolean) => void }
const Context = createContext<Folds | null>(null)

// The UI state belongs above the per-photo controls. Keep local drafts,
// eyedroppers and comparison modes scoped to the currently visible photo.
export default function DevelopFolds(props: Props) {
  return <ProjectFolds key={props.projectId} {...props} />
}

function ProjectFolds({ projectId, children }: Props) {
  const [expanded, setExpanded] = useState(() => preferences.read(projectId))
  const previous = useRef(expanded)
  useEffect(() => {
    if (previous.current === expanded) return
    previous.current = expanded
    preferences.save(projectId, expanded)
  }, [projectId, expanded])
  const value = useMemo<Folds>(
    () => ({
      expanded,
      setOpen(group, open) {
        setExpanded((state) => (!!state[group] === open ? state : { ...state, [group]: open }))
      },
    }),
    [expanded],
  )
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useDevelopFolds() {
  const folds = useContext(Context)
  if (!folds) throw Error('调色面板缺少项目上下文')
  return folds
}

// Other inspectors continue to own their disclosure state. Only LUT and
// the browser edition's basic color groups opt in to the project preference.
export function useFoldOpen(group: DevelopFold | undefined, initial: boolean) {
  const folds = useContext(Context)
  const local = useState(initial)
  if (!folds || !group) return local
  return [!!folds.expanded[group], (open: boolean) => folds.setOpen(group, open)] as const
}

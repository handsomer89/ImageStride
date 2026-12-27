type Question = { detail: string; checkboxLabel?: string; checkboxChecked?: boolean; defaultId: number }

// Use the same picker and confirmation path as the desktop client.
export function chooseOriginal(file: string, confirm?: (options: Question) => Promise<void> | void, batch = false) {
  return {
    async showOpenDialog() {
      return { canceled: false, filePaths: [file] }
    },
    async showMessageBox(_window: unknown, options: Question) {
      await confirm?.(options)
      return { response: 0, checkboxChecked: batch }
    },
  }
}

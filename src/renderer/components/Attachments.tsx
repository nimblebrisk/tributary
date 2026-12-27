import { FileText, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Attachment } from '@shared/types'
import type { PendingFile } from '../files'
import { unwrap } from '../state'

/** Files waiting to be sent with the next message. */
export function PendingFiles({ files, onRemove }: { files: PendingFile[]; onRemove: (id: string) => void }) {
  return (
    <ul className="attachments">
      {files.map(({ id, name, preview }) => (
        <li key={id} className={preview ? 'attachment picture' : 'attachment'} title={name}>
          {preview ? <img src={preview} alt={name} /> : <><FileText size={14} /><span>{name}</span></>}
          <button type="button" onClick={() => onRemove(id)} aria-label={`Remove ${name}`}><X size={12} /></button>
        </li>
      ))}
    </ul>
  )
}

/** Files that went with a message. */
export function SentFiles({ conversationId, files }: { conversationId: string; files: Attachment[] }) {
  return (
    <ul className="attachments sent">
      {files.map((file) => (
        <li key={file.id} className={file.kind === 'image' ? 'attachment picture' : 'attachment'} title={file.name}>
          {file.kind === 'image'
            ? <Picture conversationId={conversationId} file={file} />
            : <><FileText size={14} /><span>{file.name}</span></>}
        </li>
      ))}
    </ul>
  )
}

function Picture({ conversationId, file }: { conversationId: string; file: Attachment }) {
  const [address, setAddress] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    let made: string | null = null
    let current = true
    unwrap(window.app.getImage(conversationId, file.id)).then(
      (data) => {
        if (!current) return
        made = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>]))
        setAddress(made)
      },
      () => { if (current) setMissing(true) }
    )
    return () => {
      current = false
      if (made) URL.revokeObjectURL(made)
    }
  }, [conversationId, file.id])
  if (missing) return <span>{file.name} is no longer available</span>
  return address && <img src={address} alt={file.name} />
}

import { useEffect, useState, type FormEvent } from 'react'
import { post } from '../../shared/http'
import { Icon } from '../../shared/ui/Icon'

const endpoint = '/api/appointments/profile'
type Profile = { name: string; phone: string }

export function PersonalProfile({
  ready,
  accountEmail,
}: {
  ready: boolean
  accountEmail?: string | null
}) {
  const [profile, setProfile] = useState<Profile>({ name: '', phone: '' })
  const [available, setAvailable] = useState(false)
  const [editing, setEditing] = useState(false)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    fetch(endpoint, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error()
        const result = await response.json()
        if (!controller.signal.aborted) {
          setProfile(result.profile)
          setAvailable(result.available)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('Mình chưa đọc được hồ sơ.')
      })
    return () => controller.abort()
  }, [ready])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    setBusy(true)
    setStatus('')
    try {
      const response = await fetch(
        endpoint,
        post({ name: data.get('name'), phone: data.get('phone') }),
      )
      if (response.status === 400) {
        setStatus('Số điện thoại cần có từ 7 đến 15 chữ số.')
        return
      }
      if (!response.ok) throw new Error()
      setProfile((await response.json()).profile)
      setEditing(false)
      setStatus('Đã lưu hồ sơ.')
    } catch {
      setStatus('Mình chưa lưu được hồ sơ. Bạn có thể thử lại.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel personal-profile" aria-labelledby="profile-title">
      <div className="personal-profile-head">
        <span className="call-avatar">
          <Icon name="person" />
        </span>
        <div>
          <h2 id="profile-title">Thông tin cá nhân</h2>
          <p>Tên, email và số điện thoại của bạn.</p>
        </div>
        {available && !editing && (
          <button
            className="secondary"
            type="button"
            onClick={() => {
              setStatus('')
              setEditing(true)
            }}
          >
            Chỉnh sửa
          </button>
        )}
      </div>
      {!editing ? (
        <dl className="personal-profile-details">
          <div>
            <dt>Tên</dt>
            <dd>{profile.name || 'Chưa có tên'}</dd>
          </div>
          <div>
            <dt>Email</dt>
            <dd>{accountEmail || 'Chưa liên kết email'}</dd>
          </div>
          <div>
            <dt>Số điện thoại</dt>
            <dd>{profile.phone || 'Chưa có số điện thoại'}</dd>
          </div>
        </dl>
      ) : (
        <form onSubmit={save}>
          <label>
            Tên
            <input
              name="name"
              defaultValue={profile.name}
              maxLength={90}
              autoComplete="name"
              autoFocus
            />
          </label>
          <label>
            Email
            <input type="email" value={accountEmail || 'Chưa liên kết email'} disabled readOnly />
          </label>
          <label>
            Số điện thoại
            <input
              type="tel"
              name="phone"
              defaultValue={profile.phone}
              maxLength={30}
              autoComplete="tel"
            />
          </label>
          <div className="actions">
            <button disabled={busy}>Lưu hồ sơ</button>
            <button
              className="secondary"
              disabled={busy}
              type="button"
              onClick={() => {
                setEditing(false)
                setStatus('')
              }}
            >
              Hủy
            </button>
          </div>
        </form>
      )}
      {status && <p role="status">{status}</p>}
    </section>
  )
}

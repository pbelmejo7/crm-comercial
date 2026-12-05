import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, UserPlus, Users } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Toggle, useConfirm, useToast } from '../components/ui';
import { api, type Role } from '../lib/api';
import { useApp } from '../lib/app';
import { relative } from '../lib/format';

interface User {
  id: string;
  username: string;
  name: string;
  role: Role;
  expertId: string | null;
  active: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
}

const ROLE_LABEL: Record<Role, string> = { admin: 'Admin', dono: 'Dono', comercial: 'Comercial', suporte: 'Suporte' };
const ROLE_HINT: Record<Role, string> = {
  admin: 'tudo, inclusive chaves de API',
  dono: 'tudo menos chaves de API',
  comercial: 'conversa, fila, aprova disparos e cria lotes',
  suporte: 'conversa e marca aluno',
};

function PasswordModal({ data, onClose }: { data: { username: string; temporaryPassword: string } | null; onClose: () => void }) {
  const toast = useToast();
  return (
    <Modal open={!!data} onClose={onClose} title="Senha provisória" footer={<Button variant="primary" onClick={onClose}>Já anotei</Button>}>
      {data && (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-muted-fg">
            Passe para <strong className="text-fg">{data.username}</strong> por um canal privado. Ela só aparece agora: no primeiro acesso o sistema pede uma senha nova.
          </p>
          <div className="flex items-center gap-2 rounded-lg border border-line bg-muted px-3 py-2">
            <code className="flex-1 font-mono text-base font-bold tracking-wide select-all">{data.temporaryPassword}</code>
            <Button
              size="sm"
              icon={<Copy className="size-3.5" />}
              onClick={() => {
                void navigator.clipboard.writeText(data.temporaryPassword).then(() => toast('Senha copiada'));
              }}
            >
              Copiar
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function NewUserModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (d: { username: string; temporaryPassword: string }) => void }) {
  const { meta, can } = useApp();
  const qc = useQueryClient();
  const toast = useToast();
  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('comercial');
  const [expertId, setExpertId] = useState('');
  const m = useMutation({
    mutationFn: () => api.post<{ username: string; temporaryPassword: string }>('/users', { username, name, role, expertId: expertId || null }),
    onSuccess: (d) => {
      void qc.invalidateQueries({ queryKey: ['users'] });
      setUsername('');
      setName('');
      onClose();
      onCreated(d);
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'não criou', 'error'),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Novo acesso"
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" loading={m.isPending} disabled={username.length < 3 || name.trim().length < 2} onClick={() => m.mutate()}>
            Criar e gerar senha
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Nome">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="Cibelly" />}</Field>
        <Field label="Usuário (login)" hint="Minúsculas, sem espaço">
          {(id) => <Input id={id} value={username} autoComplete="off" onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, ''))} placeholder="cibelly" />}
        </Field>
        <Field label="Papel" hint={ROLE_HINT[role]}>
          {(id) => (
            <Select id={id} value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {(Object.keys(ROLE_LABEL) as Role[])
                .filter((r) => r !== 'admin' || can('admin'))
                .map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <Field label="Expert padrão" hint="Qual funil abre primeiro para essa pessoa">
          {(id) => (
            <Select id={id} value={expertId} onChange={(e) => setExpertId(e.target.value)}>
              <option value="">Juntos</option>
              {meta.experts.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
    </Modal>
  );
}

function UserRow({ user, onPassword }: { user: User; onPassword: (d: { username: string; temporaryPassword: string }) => void }) {
  const { meta, can, expertName } = useApp();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const me = meta.user.id === user.id;
  const locked = user.role === 'admin' && !can('admin');
  const onError = (e: unknown) => toast(e instanceof Error ? e.message : 'erro', 'error');
  const patch = useMutation({
    mutationFn: (body: object) => api.patch(`/users/${user.id}`, body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['users'] }),
    onError,
  });
  const reset = useMutation({
    mutationFn: () => api.post<{ username: string; temporaryPassword: string }>(`/users/${user.id}/reset-password`),
    onSuccess: onPassword,
    onError,
  });
  return (
    <tr className="border-b border-line last:border-0">
      <td className="px-4 py-2.5">
        <p className="font-semibold">
          {user.name} {me && <span className="text-xs font-normal text-subtle-fg">(você)</span>}
        </p>
        <p className="text-xs text-subtle-fg">
          {user.username} · {user.lastLoginAt ? `entrou ${relative(user.lastLoginAt)}` : 'nunca entrou'}
          {user.mustChangePassword && ' · senha provisória'}
        </p>
      </td>
      <td className="px-4 py-2.5">
        <Select
          aria-label={`Papel de ${user.name}`}
          value={user.role}
          disabled={me || locked || patch.isPending}
          onChange={(e) => patch.mutate({ role: e.target.value })}
          className="h-9 w-36 text-sm"
        >
          {(Object.keys(ROLE_LABEL) as Role[])
            .filter((r) => r !== 'admin' || can('admin') || user.role === 'admin')
            .map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
        </Select>
      </td>
      <td className="hidden px-4 py-2.5 text-sm text-muted-fg md:table-cell">{user.expertId ? expertName(user.expertId) : 'Juntos'}</td>
      <td className="px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Toggle checked={user.active} disabled={me || locked || patch.isPending} onChange={(v) => patch.mutate({ active: v })} label={`Acesso de ${user.name} ativo`} />
          {!user.active && <Badge tone="red">bloqueado</Badge>}
        </div>
      </td>
      <td className="px-4 py-2.5 text-right">
        <Button
          size="sm"
          variant="ghost"
          icon={<KeyRound className="size-3.5" />}
          disabled={locked}
          loading={reset.isPending}
          onClick={async () => {
            if (await confirm({ title: `Gerar senha nova para ${user.name}?`, body: 'A senha atual deixa de funcionar e a pessoa sai de todos os aparelhos.', confirm: 'Gerar senha' })) reset.mutate();
          }}
        >
          Nova senha
        </Button>
      </td>
    </tr>
  );
}

export function TeamPage() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState<{ username: string; temporaryPassword: string } | null>(null);
  const q = useQuery({ queryKey: ['users'], queryFn: () => api.get<{ users: User[] }>('/users') });
  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6">
      <PageHeader
        title="Equipe"
        description="Quem acessa o CRM. Cada pessoa tem o próprio login; ninguém compartilha senha."
        actions={
          <Button variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setOpen(true)}>
            Novo acesso
          </Button>
        }
      />
      {q.isLoading && <Spinner />}
      <ErrorBox error={q.error} />
      {q.data && q.data.users.length === 0 && <Empty icon={<Users className="size-8" />} title="Ninguém cadastrado" />}
      {q.data && q.data.users.length > 0 && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-subtle-fg">
                  <th className="px-4 py-2 font-semibold">Pessoa</th>
                  <th className="px-4 py-2 font-semibold">Papel</th>
                  <th className="hidden px-4 py-2 font-semibold md:table-cell">Funil padrão</th>
                  <th className="px-4 py-2 font-semibold">Acesso</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {q.data.users.map((u) => (
                  <UserRow key={u.id} user={u} onPassword={setPassword} />
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      <NewUserModal open={open} onClose={() => setOpen(false)} onCreated={setPassword} />
      <PasswordModal data={password} onClose={() => setPassword(null)} />
    </div>
  );
}

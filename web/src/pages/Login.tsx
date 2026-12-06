import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Button, ErrorBox, Field, Input } from '../components/ui';
import { api } from '../lib/api';

function Shell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-slate-900 px-4 py-10">
      <div className="w-full max-w-sm rounded-2xl bg-card p-6 shadow-pop">
        <div className="mb-5 flex items-center gap-2.5">
          <img src="/favicon.svg" alt="" className="size-9" />
          <div>
            <h1 className="text-lg font-bold">{title}</h1>
            <p className="text-xs text-muted-fg">{subtitle}</p>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

export function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const qc = useQueryClient();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const r = await api.post<{ mustChangePassword: boolean }>('/auth/login', { username, password });
      qc.clear();
      navigate(r.mustChangePassword ? '/trocar-senha' : (params.get('volta') ?? '/'), { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'não foi possível entrar');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Shell title="CRM Comercial" subtitle="Shop Center · Cauã e Lucena">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label="Usuário">{(id) => <Input id={id} autoComplete="username" autoCapitalize="none" value={username} onChange={(e) => setUsername(e.target.value)} required />}</Field>
        <Field label="Senha">{(id) => <Input id={id} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}</Field>
        {error && <ErrorBox error={error} />}
        <Button type="submit" variant="primary" loading={loading} className="mt-1 w-full">
          Entrar
        </Button>
      </form>
    </Shell>
  );
}

export function PasswordPage() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== again) return setError('as duas senhas novas não são iguais');
    setLoading(true);
    setError(null);
    try {
      await api.post('/auth/password', { current, next });
      qc.clear();
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'não foi possível trocar a senha');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Shell title="Crie sua senha" subtitle="A senha que você recebeu é provisória">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label="Senha provisória">{(id) => <Input id={id} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />}</Field>
        <Field label="Senha nova" hint="Pelo menos 10 caracteres.">
          {(id) => <Input id={id} type="password" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} required />}
        </Field>
        <Field label="Repita a senha nova">{(id) => <Input id={id} type="password" autoComplete="new-password" minLength={10} value={again} onChange={(e) => setAgain(e.target.value)} required />}</Field>
        {error && <ErrorBox error={error} />}
        <Button type="submit" variant="primary" loading={loading} className="mt-1 w-full">
          Salvar e entrar
        </Button>
      </form>
    </Shell>
  );
}

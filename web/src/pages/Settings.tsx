import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RotateCcw, Search, Trash, Upload, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Badge, Button, Card, ErrorBox, Field, IconButton, Input, Modal, PageHeader, Segmented, Select, Spinner, Textarea, Toggle, useConfirm, useToast } from '../components/ui';
import { api, type Instance, type SendMode, type Settings } from '../lib/api';
import { useApp } from '../lib/app';
import { dateTime, num } from '../lib/format';

type SecretName = 'openrouter_api_key' | 'telegram_bot_token' | 'telegram_chat_id';
type SecretInfo = { hint: string | null; updatedAt: string | null } | null;

interface SettingsData {
  settings: Settings;
  secrets: Record<SecretName, SecretInfo>;
}

interface ExpertCfg {
  id: string;
  name: string;
  salesUrl: string;
  supportAlert: boolean;
  aiMode: 'off' | 'suggest' | 'auto';
  aiPrompt: string | null;
  aiPromptDefault: string;
  aiRules: string;
}

interface Customer {
  id: string;
  phone: string | null;
  phoneLabel: string;
  email: string | null;
  name: string | null;
  source: string;
  purchased_at: string | null;
  created_at: string;
}

const MODES: { value: SendMode; label: string; text: string }[] = [
  { value: 'off', label: 'Desligado', text: 'Nada sai sozinho. O CRM recebe as mensagens e organiza o funil, mas os toques do dia são pulados.' },
  {
    value: 'approval',
    label: 'Com aprovação',
    text: 'Cada toque espera alguém aprovar na tela Aprovação. O 00 também espera e é descartado se não for aprovado em até 15 min.',
  },
  { value: 'live', label: 'Automático', text: 'Tudo sai sozinho, respeitando a janela, o intervalo e o limite de cada chip.' },
];

const WEEKDAYS = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'];

const onlyDigitsPhone = (v: string) => {
  const d = v.replace(/\D/g, '');
  return d.length === 10 || d.length === 11 ? `55${d}` : d;
};

const PHONE_RE = /^\d{12,15}$/;
const badPhone = (v: string) => v !== '' && !PHONE_RE.test(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function Section({ title, description, children, actions }: { title: string; description?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <Card className="p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold">{title}</h2>
          {description && <p className="mt-0.5 text-xs text-muted-fg">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </Card>
  );
}

function NumField({ label, hint, value, onChange, disabled, step = 1 }: { label: string; hint?: string; value: number; onChange: (v: number) => void; disabled?: boolean; step?: number }) {
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <Input
          id={id}
          type="number"
          inputMode="decimal"
          step={step}
          value={Number.isFinite(value) ? value : ''}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value === '' ? Number.NaN : Number(e.target.value))}
        />
      )}
    </Field>
  );
}

function PhoneField({ label, hint, value, onChange, disabled }: { label: string; hint: string; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const [typing, setTyping] = useState(false);
  return (
    <Field label={label} hint={value && !badPhone(value) ? `Vai para +${value}` : hint} error={!typing && badPhone(value) ? 'Número incompleto: DDD + número' : null}>
      {(id) => (
        <Input
          id={id}
          inputMode="tel"
          value={value}
          disabled={disabled}
          onFocus={() => setTyping(true)}
          onBlur={() => setTyping(false)}
          onChange={(e) => onChange(onlyDigitsPhone(e.target.value))}
          placeholder="11999998888"
        />
      )}
    </Field>
  );
}

function PhoneList({ value, onChange, disabled, max }: { value: string[]; onChange: (v: string[]) => void; disabled?: boolean; max: number }) {
  const [input, setInput] = useState('');
  const phone = onlyDigitsPhone(input);
  const ok = PHONE_RE.test(phone) && !value.includes(phone);
  const add = () => {
    if (!ok) return;
    onChange([...value, phone]);
    setInput('');
  };
  return (
    <div className="flex flex-col gap-2">
      {value.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {value.map((p) => (
            <li key={p} className="flex items-center gap-1 rounded-md border border-line bg-muted py-0.5 pr-0.5 pl-2 font-mono text-xs">
              +{p}
              {!disabled && (
                <IconButton label={`Tirar +${p}`} className="size-7" onClick={() => onChange(value.filter((x) => x !== p))}>
                  <X className="size-3.5" aria-hidden />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-subtle-fg">Nenhum número: o relatório fica no CRM (e no Telegram, se configurado).</p>
      )}
      {!disabled && value.length < max && (
        <div className="flex flex-wrap gap-2">
          <Input
            aria-label="Número que recebe o relatório"
            inputMode="tel"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
            placeholder="11999998888"
            className="max-w-xs"
          />
          <Button size="sm" icon={<Plus className="size-3.5" aria-hidden />} disabled={!ok} onClick={add}>
            Adicionar
          </Button>
        </div>
      )}
    </div>
  );
}

function TimeField({ label, hint, value, onChange, disabled }: { label: string; hint?: string; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return <Field label={label} hint={hint}>{(id) => <Input id={id} type="time" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />}</Field>;
}

function ToggleRow({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-start gap-3">
      <Toggle checked={checked} onChange={onChange} disabled={disabled} label={label} />
      <div>
        <p className="text-sm font-semibold">{label}</p>
        {hint && <p className="text-xs text-subtle-fg">{hint}</p>}
      </div>
    </div>
  );
}

// ---------- modo de envio ----------

function SendModeCard({ mode, canEdit }: { mode: SendMode; canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const m = useMutation({
    mutationFn: (sendMode: SendMode) => api.patch<{ settings: Settings }>('/settings', { sendMode }),
    onSuccess: (r) => {
      qc.setQueryData<SettingsData>(['settings'], (old) => (old ? { ...old, settings: r.settings } : old));
      void qc.invalidateQueries({ queryKey: ['meta'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast(`Envios: ${MODES.find((x) => x.value === r.settings.sendMode)?.label}`);
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'erro', 'error'),
  });
  const pick = async (next: SendMode) => {
    if (next === mode) return;
    const info = MODES.find((x) => x.value === next)!;
    const ok = await confirm({
      title: `Mudar envios para "${info.label}"?`,
      body: info.text,
      confirm: next === 'live' ? 'Ligar automático' : 'Confirmar',
      danger: next === 'live',
    });
    if (ok) m.mutate(next);
  };
  return (
    <Section title="Envios automáticos" description="A chave geral do disparo. Vale para os dois experts e todos os chips.">
      <div role="radiogroup" aria-label="Modo de envio" className="grid gap-2 sm:grid-cols-3">
        {MODES.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={mode === o.value}
            disabled={!canEdit || m.isPending}
            onClick={() => void pick(o.value)}
            className={`rounded-lg border p-3 text-left transition-colors disabled:cursor-not-allowed ${
              mode === o.value ? (o.value === 'live' ? 'border-accent bg-accent-soft' : o.value === 'approval' ? 'border-warn bg-warn-soft' : 'border-primary bg-primary-soft') : 'border-line hover:bg-muted'
            }`}
          >
            <span className="flex items-center gap-2 text-sm font-semibold">
              {o.label}
              {mode === o.value && <Badge tone={o.value === 'live' ? 'green' : o.value === 'approval' ? 'amber' : 'blue'}>atual</Badge>}
            </span>
            <span className="mt-1 block text-xs text-muted-fg">{o.text}</span>
          </button>
        ))}
      </div>
    </Section>
  );
}

// ---------- chaves ----------

function SecretField({ name, label, hint, info, canEdit, plain, children }: { name: SecretName; label: string; hint: string; info: SecretInfo; canEdit: boolean; plain?: boolean; children?: ReactNode }) {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [value, setValue] = useState('');
  const save = useMutation({
    mutationFn: (v: string | null) => api.put(`/secrets/${name}`, { value: v }),
    onSuccess: (_r, v) => {
      setValue('');
      toast(v ? 'Salvo' : 'Removido');
      void qc.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'erro', 'error'),
  });
  const fromServer = info && !info.updatedAt;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">{label}</span>
        {info ? <Badge tone="green">configurada {info.hint ?? ''}</Badge> : <Badge tone="amber">não configurada</Badge>}
        {info?.updatedAt && <span className="text-xs text-subtle-fg">em {dateTime(info.updatedAt)}</span>}
      </div>
      <p className="text-xs text-subtle-fg">{hint}</p>
      {canEdit ? (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(value.trim());
          }}
        >
          <Input
            aria-label={label}
            type={plain ? 'text' : 'password'}
            autoComplete="off"
            spellCheck={false}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={info ? 'Cole aqui para trocar' : 'Cole aqui'}
            className="min-w-0 flex-1 font-mono text-sm"
          />
          <Button type="submit" disabled={!value.trim()} loading={save.isPending && save.variables !== null}>
            Salvar
          </Button>
          {info && !fromServer && (
            <Button
              variant="danger"
              loading={save.isPending && save.variables === null}
              onClick={async () => {
                if (await confirm({ title: `Remover ${label}?`, body: 'O que depende dela para de funcionar até você colar outra.', confirm: 'Remover', danger: true })) save.mutate(null);
              }}
            >
              Remover
            </Button>
          )}
          {children}
        </form>
      ) : (
        <p className="text-xs text-subtle-fg">Só o admin troca essa chave.</p>
      )}
    </div>
  );
}

function OpenRouterTest() {
  const toast = useToast();
  const m = useMutation({
    mutationFn: () => api.post<{ label: string | null; usage: number | null; limitRemaining: number | null }>('/secrets/openrouter_api_key/test'),
    onSuccess: (r) =>
      toast(`Chave ok${r.usage != null ? ` · uso US$ ${r.usage.toFixed(2)}` : ''}${r.limitRemaining != null ? ` · resta US$ ${r.limitRemaining.toFixed(2)}` : ''}`),
    onError: (e) => toast(e instanceof Error ? e.message : 'erro', 'error'),
  });
  return (
    <Button variant="ghost" loading={m.isPending} onClick={() => m.mutate()}>
      Testar
    </Button>
  );
}

// ---------- experts ----------

function ExpertCard({ expert, canEdit }: { expert: ExpertCfg; canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(expert.name);
  const [salesUrl, setSalesUrl] = useState(expert.salesUrl);
  const [supportAlert, setSupportAlert] = useState(expert.supportAlert);
  const [aiMode, setAiMode] = useState(expert.aiMode);
  const [aiPrompt, setAiPrompt] = useState(expert.aiPrompt?.trim() ? expert.aiPrompt : expert.aiPromptDefault);
  const isDefault = aiPrompt.trim() === expert.aiPromptDefault.trim();
  const promptToSave = isDefault ? '' : aiPrompt;
  const patch: Record<string, unknown> = {};
  if (name.trim() !== expert.name) patch.name = name.trim();
  if (salesUrl.trim() !== expert.salesUrl) patch.salesUrl = salesUrl.trim();
  if (supportAlert !== expert.supportAlert) patch.supportAlert = supportAlert;
  if (aiMode !== expert.aiMode) patch.aiMode = aiMode;
  if (promptToSave.trim() !== (expert.aiPrompt ?? '').trim()) patch.aiPrompt = promptToSave;
  const dirty = Object.keys(patch).length > 0;
  const m = useMutation({
    mutationFn: () => api.patch(`/experts/${expert.id}`, patch),
    onSuccess: () => {
      toast(`${name} atualizado`);
      void qc.invalidateQueries({ queryKey: ['experts'] });
      void qc.invalidateQueries({ queryKey: ['meta'] });
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'erro', 'error'),
  });
  return (
    <Section
      title={expert.name}
      description={<span className="font-mono">{expert.id}</span>}
      actions={
        canEdit && (
          <Button variant="primary" size="sm" disabled={!dirty} loading={m.isPending} onClick={() => m.mutate()}>
            Salvar
          </Button>
        )
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Nome">{(id) => <Input id={id} value={name} disabled={!canEdit} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Link de venda" hint="Entra no lugar de [LINK] nas mensagens">
          {(id) => <Input id={id} type="url" value={salesUrl} disabled={!canEdit} onChange={(e) => setSalesUrl(e.target.value)} />}
        </Field>
      </div>
      <div className="mt-4 flex flex-col gap-4">
        <ToggleRow
          label="Avisar o suporte quando aluno chamar aqui"
          hint="Aluno que cai no número de vendas vira alerta (e mensagem no WhatsApp do suporte, se configurado na aba IA e avisos)"
          checked={supportAlert}
          onChange={setSupportAlert}
          disabled={!canEdit}
        />
        <div>
          <p className="mb-1 text-xs font-semibold text-muted-fg">Atendente IA</p>
          <Segmented
            label={`Atendente IA de ${expert.name}`}
            value={aiMode}
            onChange={(v) => canEdit && setAiMode(v)}
            size="sm"
            options={[
              { value: 'off', label: 'Desligada' },
              { value: 'suggest', label: 'Só sugere' },
              { value: 'auto', label: 'Responde sozinha' },
            ]}
          />
          <p className="mt-1 text-xs text-subtle-fg">
            {aiMode === 'off'
              ? 'Não lê as conversas nem sugere respostas.'
              : aiMode === 'suggest'
                ? 'Lê cada conversa (texto, áudio, imagem e PDF), classifica e deixa uma resposta pronta para a equipe enviar. Lead quente vai para a Cibelly.'
                : 'Além de sugerir, responde sozinha a partir do D0. Não responde no 00 nem na janela quente, quando a equipe escreveu há pouco, com a IA pausada no lead ou com o lead esperando a Cibelly.'}
          </p>
        </div>
        <div>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-muted-fg">
              O que a IA sabe do produto {isDefault ? <Badge>texto padrão</Badge> : <Badge tone="violet">personalizado</Badge>}
            </p>
            {canEdit && !isDefault && (
              <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" aria-hidden />} onClick={() => setAiPrompt(expert.aiPromptDefault)}>
                Voltar ao texto padrão
              </Button>
            )}
          </div>
          <Textarea
            aria-label={`O que a IA sabe do produto de ${expert.name}`}
            rows={14}
            value={aiPrompt}
            disabled={!canEdit}
            onChange={(e) => setAiPrompt(e.target.value)}
            className="font-mono text-xs leading-relaxed"
          />
          <p className="mt-1 text-xs text-subtle-fg">Produto, preço, garantia, lives e como responder cada objeção. Edite à vontade; o link de venda entra sozinho.</p>
        </div>
        <details className="rounded-lg border border-line bg-muted px-3 py-2">
          <summary className="cursor-pointer text-xs font-semibold text-muted-fg">Regras fixas da IA (valem sempre, não dá para mudar aqui)</summary>
          <pre className="mt-2 font-sans text-xs whitespace-pre-wrap text-fg">{expert.aiRules}</pre>
        </details>
      </div>
    </Section>
  );
}

// ---------- números da equipe ----------

function TeamNumbers({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [phone, setPhone] = useState('');
  const [label, setLabel] = useState('');
  const q = useQuery({
    queryKey: ['team-numbers'],
    queryFn: () => api.get<{ numbers: { phone: string; phoneLabel: string; label: string | null }[]; chips: { phone: string; phoneLabel: string; label: string }[] }>('/team-numbers'),
  });
  const done = () => void qc.invalidateQueries({ queryKey: ['team-numbers'] });
  const onError = (e: unknown) => toast(e instanceof Error ? e.message : 'erro', 'error');
  const add = useMutation({
    mutationFn: () => api.post('/team-numbers', { phone, label }),
    onSuccess: () => {
      setPhone('');
      setLabel('');
      done();
    },
    onError,
  });
  const del = useMutation({ mutationFn: (p: string) => api.del(`/team-numbers/${p}`), onSuccess: done, onError });
  return (
    <Section title="Números da equipe" description="Mensagens desses números não viram lead nem entram no funil.">
      {q.isLoading && <Spinner />}
      <ErrorBox error={q.error} />
      <ul className="flex flex-col divide-y divide-line">
        {q.data?.numbers.map((n) => (
          <li key={n.phone} className="flex items-center justify-between gap-2 py-2 text-sm">
            <span>
              <span className="font-semibold tabular-nums">{n.phoneLabel}</span>
              {n.label && <span className="text-muted-fg"> · {n.label}</span>}
            </span>
            {canEdit && (
              <IconButton label={`Remover ${n.phoneLabel}`} onClick={() => del.mutate(n.phone)}>
                <Trash className="size-4" />
              </IconButton>
            )}
          </li>
        ))}
        {q.data?.chips.map((n) => (
          <li key={`chip-${n.phone}`} className="flex items-center justify-between gap-2 py-2 text-sm">
            <span>
              <span className="font-semibold tabular-nums">{n.phoneLabel}</span>
              <span className="text-muted-fg"> · {n.label}</span>
            </span>
            <Badge>automático</Badge>
          </li>
        ))}
      </ul>
      {canEdit && (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <Field label="Telefone com DDD" className="min-w-44 flex-1">
            {(id) => <Input id={id} inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(11) 98888-7777" />}
          </Field>
          <Field label="De quem" className="min-w-44 flex-1">
            {(id) => <Input id={id} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Cibelly" />}
          </Field>
          <Button type="submit" icon={<Plus className="size-4" />} disabled={!phone} loading={add.isPending}>
            Adicionar
          </Button>
        </form>
      )}
    </Section>
  );
}

// ---------- compradores ----------

function ImportCustomersModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { meta } = useApp();
  const qc = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState('');
  const [expertId, setExpertId] = useState('');
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).length;
  const m = useMutation({
    mutationFn: () => api.post<{ saved: number; invalid: number; movedToAluno: number }>('/customers/import', { text, expertId: expertId || null }),
    onSuccess: (r) => {
      toast(`${num(r.saved)} comprador(es) salvos · ${num(r.movedToAluno)} lead(s) movidos para Aluno${r.invalid ? ` · ${num(r.invalid)} linha(s) sem telefone nem e-mail` : ''}`);
      setText('');
      void qc.invalidateQueries({ queryKey: ['customers'] });
      void qc.invalidateQueries({ queryKey: ['board'] });
      onClose();
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'erro', 'error'),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Importar compradores"
      wide
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={!lines} loading={m.isPending} onClick={() => m.mutate()}>
            Importar {lines ? num(lines) : ''} linha(s)
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-fg">
          Uma pessoa por linha, com telefone e/ou e-mail (nome opcional), separados por vírgula, ponto e vírgula ou tab. Dá para colar direto da planilha. Quem estiver no funil
          sai da cadência e vai para Aluno.
        </p>
        <Field label="Expert">
          {(id) => (
            <Select id={id} value={expertId} onChange={(e) => setExpertId(e.target.value)}>
              <option value="">Os dois</option>
              {meta.experts.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Lista">
          {(id) => <Textarea id={id} rows={10} value={text} onChange={(e) => setText(e.target.value)} placeholder={'Maria Souza;11988887777;maria@email.com\n5521977776666'} className="font-mono text-sm" />}
        </Field>
      </div>
    </Modal>
  );
}

function Customers({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [applied, setApplied] = useState('');
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ['customers', applied], queryFn: () => api.get<{ total: number; customers: Customer[] }>(`/customers?q=${encodeURIComponent(applied)}`) });
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/customers/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['customers'] }),
    onError: (e) => toast(e instanceof Error ? e.message : 'erro', 'error'),
  });
  return (
    <Section
      title="Compradores"
      description={`Quem já comprou não recebe cadência: vira Aluno na hora em que chamar. ${q.data ? `${num(q.data.total)} na lista.` : ''}`}
      actions={
        canEdit && (
          <Button size="sm" icon={<Upload className="size-3.5" />} onClick={() => setOpen(true)}>
            Importar lista
          </Button>
        )
      }
    >
      <form
        className="mb-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied(search.trim());
        }}
      >
        <Input aria-label="Buscar comprador" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nome, e-mail ou telefone" />
        <Button type="submit" icon={<Search className="size-4" />}>
          Buscar
        </Button>
      </form>
      {q.isLoading && <Spinner />}
      <ErrorBox error={q.error} />
      {q.data && q.data.customers.length === 0 && <p className="py-4 text-center text-sm text-muted-fg">{applied ? 'Ninguém encontrado.' : 'Lista vazia. Importe os compradores para o CRM reconhecer alunos.'}</p>}
      {q.data && q.data.customers.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-subtle-fg">
                <th className="py-2 pr-3 font-semibold">Nome</th>
                <th className="py-2 pr-3 font-semibold">Telefone</th>
                <th className="hidden py-2 pr-3 font-semibold sm:table-cell">E-mail</th>
                <th className="hidden py-2 pr-3 font-semibold md:table-cell">Origem</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {q.data.customers.map((c) => (
                <tr key={c.id} className="border-b border-line last:border-0">
                  <td className="py-2 pr-3">{c.name ?? '—'}</td>
                  <td className="py-2 pr-3 tabular-nums">{c.phoneLabel || '—'}</td>
                  <td className="hidden py-2 pr-3 sm:table-cell">{c.email ?? '—'}</td>
                  <td className="hidden py-2 pr-3 text-xs text-subtle-fg md:table-cell">
                    {c.source} · {dateTime(c.created_at)}
                  </td>
                  <td className="py-2 text-right">
                    {canEdit && (
                      <IconButton label={`Remover ${c.name ?? c.phoneLabel}`} onClick={() => del.mutate(c.id)}>
                        <Trash className="size-4" />
                      </IconButton>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ImportCustomersModal open={open} onClose={() => setOpen(false)} />
    </Section>
  );
}

// ---------- página ----------

type Tab = 'envio' | 'ia' | 'experts' | 'numeros';

export function SettingsPage() {
  const { can } = useApp();
  const qc = useQueryClient();
  const toast = useToast();
  const canEdit = can('admin', 'dono');
  const [tab, setTab] = useState<Tab>('envio');
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api.get<SettingsData>('/settings') });
  const experts = useQuery({ queryKey: ['experts'], queryFn: () => api.get<{ experts: ExpertCfg[] }>('/experts'), enabled: tab === 'experts' });
  const [draft, setDraft] = useState<Settings | null>(null);
  useEffect(() => {
    if (q.data) setDraft(q.data.settings);
  }, [q.data]);

  const saved = q.data?.settings;
  const chips = useQuery({ queryKey: ['instances'], queryFn: () => api.get<{ instances: Instance[] }>('/instances') });
  const changed = draft && saved ? (Object.keys(draft) as (keyof Settings)[]).filter((k) => k !== 'sendMode' && !same(draft[k], saved[k])) : [];
  const invalid = draft
    ? changed.some((k) => typeof draft[k] === 'number' && !Number.isFinite(draft[k])) || badPhone(draft.supportAlertPhone) || badPhone(draft.cibellyAlertPhone)
    : false;
  const save = useMutation({
    mutationFn: () => api.patch<{ settings: Settings }>('/settings', Object.fromEntries(changed.map((k) => [k, draft![k]]))),
    onSuccess: (r) => {
      qc.setQueryData<SettingsData>(['settings'], (old) => (old ? { ...old, settings: r.settings } : old));
      toast('Configurações salvas');
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'erro', 'error'),
  });

  if (q.isLoading || (q.data && !draft)) return <Spinner />;
  if (!q.data || !draft) return <div className="p-4"><ErrorBox error={q.error} /></div>;

  const set = <K extends keyof Settings>(k: K) => (v: Settings[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const ro = !canEdit;

  return (
    <div className="mx-auto max-w-4xl p-4 pb-24 sm:p-6 sm:pb-24">
      <PageHeader
        title="Configurações"
        description={canEdit ? undefined : 'Você pode ver, mas só admin e dono alteram.'}
        actions={
          <Segmented
            label="Seção"
            value={tab}
            onChange={setTab}
            size="sm"
            options={[
              { value: 'envio', label: 'Envio e horários' },
              { value: 'ia', label: 'IA e avisos' },
              { value: 'experts', label: 'Experts' },
              { value: 'numeros', label: 'Números e compradores' },
            ]}
          />
        }
      />

      {tab === 'envio' && (
        <div className="flex flex-col gap-4">
          <SendModeCard mode={q.data.settings.sendMode} canEdit={canEdit} />
          <Section title="Janela e cadência" description="Horário de Brasília. Fora da janela nada é enviado; o que estava marcado espera a próxima abertura.">
            <div className="grid gap-3 sm:grid-cols-3">
              <TimeField label="Começa a enviar" value={draft.windowStart} onChange={set('windowStart')} disabled={ro} />
              <TimeField label="Para de enviar" value={draft.windowEnd} onChange={set('windowEnd')} disabled={ro} />
              <TimeField label="Horário da cadência" hint="D0–D7, reativação e nutrição" value={draft.cadenceTime} onChange={set('cadenceTime')} disabled={ro} />
              <NumField label="Espalhar os envios por (min)" hint="Cada lead sorteia um minuto entre o horário e +N" value={draft.spreadMinutes} onChange={set('spreadMinutes')} disabled={ro} />
              <NumField label="Intervalo mínimo entre toques (h)" hint="Entre dois fluxos para o mesmo lead" value={draft.minGapHours} onChange={set('minGapHours')} disabled={ro} step={0.5} />
            </div>
          </Section>
          <Section title="Primeiro contato e janela quente">
            <div className="grid gap-3 sm:grid-cols-3">
              <NumField label="Espera antes do 00 (s)" hint="Contada da primeira mensagem do lead" value={draft.firstFlowDelaySeconds} onChange={set('firstFlowDelaySeconds')} disabled={ro} />
              <NumField label="Descarta o 00 depois de (min)" hint="Se não saiu até lá, não manda mais" value={draft.firstFlowMaxAgeMinutes} onChange={set('firstFlowMaxAgeMinutes')} disabled={ro} />
              <NumField label="Janela quente da Cibelly (min)" value={draft.hotWindowMinutes} onChange={set('hotWindowMinutes')} disabled={ro} />
              <NumField
                label="Conversa ativa: falou nos últimos (min)"
                hint="No fim da janela quente, quem ainda está falando vai para Em conversa"
                value={draft.activeConversationMinutes}
                onChange={set('activeConversationMinutes')}
                disabled={ro}
              />
              <NumField label="Conversa parada volta à cadência em (h)" value={draft.conversaStallHours} onChange={set('conversaStallHours')} disabled={ro} step={0.5} />
            </div>
          </Section>
          <Section title="Reativação">
            <div className="flex flex-col gap-3">
              <ToggleRow
                label="Lotes automáticos"
                hint="Todo dia, quem terminou a cadência há X dias sem comprar entra num lote de reativação"
                checked={draft.autoReactivation}
                onChange={set('autoReactivation')}
                disabled={ro}
              />
              <div className="grid gap-3 sm:grid-cols-3">
                <NumField label="Dias depois do fim da cadência" value={draft.reactivationAfterDays} onChange={set('reactivationAfterDays')} disabled={ro} />
                <NumField label="Máximo de leads por lote" value={draft.reactivationBatchMax} onChange={set('reactivationBatchMax')} disabled={ro} />
              </div>
            </div>
          </Section>
          <Section title="Quando o lead pede para sair">
            <div className="flex flex-col gap-3">
              <ToggleRow label="Mandar despedida" hint="Uma única mensagem e o lead sai de todos os fluxos" checked={draft.farewellEnabled} onChange={set('farewellEnabled')} disabled={ro} />
              <Field label="Texto da despedida">{(id) => <Textarea id={id} rows={3} value={draft.farewellText} onChange={(e) => set('farewellText')(e.target.value)} disabled={ro || !draft.farewellEnabled} />}</Field>
            </div>
          </Section>
          <Section title="Relatórios do analista" description="O semanal sempre vai para os números abaixo. O diário vai até a data marcada (as 2 primeiras semanas) e depois fica só no CRM.">
            <div className="grid gap-3 sm:grid-cols-3">
              <TimeField label="Relatório do dia às" value={draft.dailyReportTime} onChange={set('dailyReportTime')} disabled={ro} />
              <Field label="Relatório da semana no dia">
                {(id) => (
                  <Select id={id} value={draft.weeklyReportWeekday} disabled={ro} onChange={(e) => set('weeklyReportWeekday')(Number(e.target.value))}>
                    {WEEKDAYS.map((d, i) => (
                      <option key={d} value={i + 1}>
                        {d}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <TimeField label="às" value={draft.weeklyReportTime} onChange={set('weeklyReportTime')} disabled={ro} />
            </div>
            <div className="mt-4 flex flex-col gap-3 border-t border-line pt-4">
              <div>
                <p className="mb-1 text-xs font-semibold text-muted-fg">WhatsApp que recebe o relatório (até 5)</p>
                <PhoneList value={draft.reportPhones} onChange={set('reportPhones')} disabled={ro} max={5} />
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Sai pelo chip" hint="Se ele estiver desconectado, usa outro conectado">
                  {(id) => (
                    <Select id={id} value={draft.reportInstanceId} disabled={ro} onChange={(e) => set('reportInstanceId')(e.target.value)}>
                      <option value="">Automático</option>
                      {chips.data?.instances.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Diário no WhatsApp até" hint={draft.dailyReportWhatsappUntil ? 'Depois disso o diário fica só no CRM' : 'Vazio: o diário não vai por WhatsApp'}>
                  {(id) => <Input id={id} type="date" value={draft.dailyReportWhatsappUntil} disabled={ro} onChange={(e) => set('dailyReportWhatsappUntil')(e.target.value)} />}
                </Field>
              </div>
            </div>
          </Section>
        </div>
      )}

      {tab === 'ia' && (
        <div className="flex flex-col gap-4">
          <Section title="OpenRouter (IA)" description="Leitura de áudio, imagem e PDF, leitura das conversas, sugestões de resposta e leitura do relatório.">
            <div className="flex flex-col gap-4">
              <SecretField
                name="openrouter_api_key"
                label="Chave da OpenRouter"
                hint="Fica guardada criptografada no servidor; depois de salva, ninguém consegue ver de novo."
                info={q.data.secrets.openrouter_api_key}
                canEdit={can('admin')}
              >
                {q.data.secrets.openrouter_api_key && <OpenRouterTest />}
              </SecretField>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Modelo rápido" hint="Áudio, imagem, PDF e classificação">
                  {(id) => <Input id={id} value={draft.aiModelFast} disabled={ro} onChange={(e) => set('aiModelFast')(e.target.value)} className="font-mono text-sm" />}
                </Field>
                <Field label="Modelo de resposta" hint="Sugestões e respostas automáticas">
                  {(id) => <Input id={id} value={draft.aiModelReply} disabled={ro} onChange={(e) => set('aiModelReply')(e.target.value)} className="font-mono text-sm" />}
                </Field>
              </div>
              <ToggleRow
                label="IA confere antes de cada toque"
                hint="Antes de D0–D7 e reativação, a IA lê a conversa e segura o toque se ele não fizer sentido. Uma chamada a mais por toque."
                checked={draft.aiGate}
                onChange={set('aiGate')}
                disabled={ro}
              />
            </div>
          </Section>
          <Section title="Atendente IA: tempos" description="Valem para os dois experts. O modo de cada um (desligada, só sugere, responde sozinha) fica na aba Experts.">
            <div className="grid gap-3 sm:grid-cols-3">
              <NumField label="Espera o lead parar de escrever (s)" hint="Junta as mensagens seguidas e lê tudo de uma vez" value={draft.aiDebounceSeconds} onChange={set('aiDebounceSeconds')} disabled={ro} />
              <NumField
                label="Fica quieta depois que a equipe escreve (min)"
                hint="Se alguém respondeu pelo celular ou pelo CRM nesse tempo, a IA não responde sozinha"
                value={draft.teamTakeoverMinutes}
                onChange={set('teamTakeoverMinutes')}
                disabled={ro}
              />
              <NumField
                label="Lead quente espera a Cibelly por (min)"
                hint="Nesse tempo a IA não responde sozinha. Se a Cibelly não pegar, o aviso fecha e a IA volta"
                value={draft.hotHandoffMinutes}
                onChange={set('hotHandoffMinutes')}
                disabled={ro}
              />
            </div>
          </Section>
          <Section title="Avisos no WhatsApp" description="Saem por um chip conectado (do próprio expert quando dá) e trazem o link da conversa no CRM.">
            <div className="flex flex-col gap-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <PhoneField label="WhatsApp da Cibelly" hint="Recebe cada lead quente. Vazio: só aparece na fila" value={draft.cibellyAlertPhone} onChange={set('cibellyAlertPhone')} disabled={ro} />
                <PhoneField label="WhatsApp do suporte" hint="Recebe cada aluno que chamar. Vazio: só alerta no CRM" value={draft.supportAlertPhone} onChange={set('supportAlertPhone')} disabled={ro} />
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <NumField
                  label="Responde o aluno depois de (min)"
                  hint="Se ninguém respondeu até lá. 0 desliga. Só com envios automáticos"
                  value={draft.studentAckMinutes}
                  onChange={set('studentAckMinutes')}
                  disabled={ro}
                />
                <Field label="Texto para o aluno" className="sm:col-span-2">
                  {(id) => <Textarea id={id} rows={3} value={draft.studentAckText} onChange={(e) => set('studentAckText')(e.target.value)} disabled={ro || draft.studentAckMinutes === 0} />}
                </Field>
              </div>
            </div>
          </Section>
          <Section title="Avisos no Telegram" description="Alertas na hora e os relatórios do analista. Para configurar depois.">
            <div className="flex flex-col gap-4">
              <SecretField name="telegram_bot_token" label="Token do bot" hint="Dado pelo @BotFather ao criar o bot." info={q.data.secrets.telegram_bot_token} canEdit={can('admin')} />
              <SecretField name="telegram_chat_id" label="ID do grupo" hint="Grupo onde o bot posta." info={q.data.secrets.telegram_chat_id} canEdit={can('admin')} plain />
            </div>
          </Section>
        </div>
      )}

      {tab === 'experts' && (
        <div className="flex flex-col gap-4">
          {experts.isLoading && <Spinner />}
          <ErrorBox error={experts.error} />
          {experts.data?.experts.map((e) => (
            <ExpertCard key={`${e.id}-${e.name}-${e.salesUrl}-${e.aiMode}-${e.supportAlert}-${(e.aiPrompt ?? '').length}`} expert={e} canEdit={canEdit} />
          ))}
        </div>
      )}

      {tab === 'numeros' && (
        <div className="flex flex-col gap-4">
          <TeamNumbers canEdit={canEdit} />
          <Customers canEdit={canEdit} />
        </div>
      )}

      {canEdit && changed.length > 0 && (tab === 'envio' || tab === 'ia') && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-card/95 px-4 py-3 shadow-pop backdrop-blur lg:left-56">
          <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-fg">
              {changed.length} alteração(ões) sem salvar{invalid && <span className="text-danger"> · confira os números e telefones</span>}
            </p>
            <div className="flex gap-2">
              <Button onClick={() => setDraft(saved!)}>Descartar</Button>
              <Button variant="primary" disabled={invalid} loading={save.isPending} onClick={() => save.mutate()}>
                Salvar
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

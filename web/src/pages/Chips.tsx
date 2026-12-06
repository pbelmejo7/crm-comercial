import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Power, QrCode, RefreshCw, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Toggle, useConfirm, useToast } from '../components/ui';
import { api, type Instance } from '../lib/api';
import { useApp } from '../lib/app';
import { dateTime, relative } from '../lib/format';

/** Códigos de desconexão do WhatsApp (Baileys) que a Evolution repassa. */
const REASON: Record<string, string> = {
  '401': 'desconectado pelo celular',
  '403': 'número bloqueado pelo WhatsApp',
  '408': 'conexão expirou',
  '411': 'versão do WhatsApp incompatível',
  '428': 'conexão caiu',
  '440': 'aberto em outro computador',
  '500': 'sessão corrompida: leia o QR de novo',
  '503': 'WhatsApp fora do ar',
  '515': 'reiniciando a conexão',
};
const reasonText = (r: string | null) => (!r ? '' : /^\d+$/.test(r) ? (REASON[r] ?? '') : r);

function NewChipModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { meta } = useApp();
  const qc = useQueryClient();
  const toast = useToast();
  const [expertId, setExpertId] = useState(meta.experts[0]?.id ?? '');
  const [id, setId] = useState('');
  const [label, setLabel] = useState('');
  const m = useMutation({
    mutationFn: () => api.post('/instances', { id, expertId, label }),
    onSuccess: () => {
      toast('Chip criado: leia o QR com o celular');
      void qc.invalidateQueries({ queryKey: ['instances'] });
      onClose();
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'não criou', 'error'),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Novo chip"
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" loading={m.isPending} disabled={!id || !label} onClick={() => m.mutate()}>
            Criar e gerar QR
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Expert">
          {(fid) => (
            <Select
              id={fid}
              value={expertId}
              onChange={(e) => {
                setExpertId(e.target.value);
              }}
            >
              {meta.experts.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Identificador" hint="Minúsculas e hífen. Ex.: caua-01 (não muda depois)">
          {(fid) => <Input id={fid} value={id} onChange={(e) => setId(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))} placeholder={`${expertId}-01`} />}
        </Field>
        <Field label="Nome na tela">{(fid) => <Input id={fid} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Cauã 01" />}</Field>
      </div>
    </Modal>
  );
}

function ChipCard({ chip }: { chip: Instance }) {
  const { expertName, can } = useApp();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const owner = can('admin', 'dono');
  const [cap, setCap] = useState(String(chip.dailyCap));
  const [gap, setGap] = useState(String(chip.minGapSeconds));
  const [number, setNumber] = useState('');
  const refresh = () => void qc.invalidateQueries({ queryKey: ['instances'] });
  const onError = (e: unknown) => toast(e instanceof Error ? e.message : 'erro', 'error');
  const connect = useMutation({ mutationFn: (withNumber: boolean) => api.post(`/instances/${chip.id}/connect`, withNumber ? { number } : {}), onSuccess: refresh, onError });
  const check = useMutation({ mutationFn: () => api.post(`/instances/${chip.id}/refresh`), onSuccess: refresh, onError });
  const logout = useMutation({ mutationFn: () => api.post(`/instances/${chip.id}/logout`), onSuccess: refresh, onError });
  const patch = useMutation({ mutationFn: (body: object) => api.patch(`/instances/${chip.id}`, body), onSuccess: refresh, onError });

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold">
            <Smartphone className="size-4 text-subtle-fg" aria-hidden /> {chip.label}
            <Badge tone={chip.status === 'open' ? 'green' : chip.status === 'connecting' ? 'amber' : 'red'}>
              {chip.status === 'open' ? 'conectado' : chip.status === 'connecting' ? 'esperando leitura do QR' : 'desconectado'}
            </Badge>
          </h2>
          <p className="mt-0.5 text-sm text-muted-fg">
            {expertName(chip.expertId)} · {chip.phoneLabel || 'número aparece depois de conectar'} · <span className="font-mono text-xs">{chip.id}</span>
          </p>
          <p className="text-xs text-subtle-fg">
            Estado desde {dateTime(chip.statusChangedAt)}
            {reasonText(chip.statusReason) ? ` (${reasonText(chip.statusReason)})` : ''} · último envio {relative(chip.lastSendAt) || 'nunca'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={check.isPending} onClick={() => check.mutate()}>
            Conferir
          </Button>
          {owner && chip.status !== 'open' && (
            <Button size="sm" variant="primary" icon={<QrCode className="size-3.5" />} loading={connect.isPending} onClick={() => connect.mutate(false)}>
              Gerar QR
            </Button>
          )}
          {owner && chip.status === 'open' && (
            <Button
              size="sm"
              variant="danger"
              icon={<Power className="size-3.5" />}
              loading={logout.isPending}
              onClick={async () => {
                if (await confirm({ title: `Desconectar ${chip.label}?`, body: 'O WhatsApp sai do CRM. Para voltar, é preciso ler o QR de novo com o celular.', confirm: 'Desconectar', danger: true })) logout.mutate();
              }}
            >
              Desconectar
            </Button>
          )}
        </div>
      </div>

      {chip.status !== 'open' && (chip.qr || chip.pairingCode) && (
        <div className="mt-4 flex flex-wrap items-center gap-5 rounded-xl border border-dashed border-line bg-muted/50 p-4">
          {chip.qr && <img src={chip.qr} alt={`QR code para conectar ${chip.label}`} className="size-56 rounded-lg bg-white p-2" />}
          <div className="max-w-sm text-sm text-muted-fg">
            <p className="font-semibold text-fg">No celular do expert:</p>
            <ol className="mt-1 list-decimal pl-5">
              <li>WhatsApp → Configurações → Dispositivos conectados</li>
              <li>Conectar dispositivo e aponte para o QR</li>
            </ol>
            <p className="mt-2 text-xs">O QR muda sozinho a cada ~40 s (atualizado {relative(chip.qrUpdatedAt)}).</p>
            {chip.pairingCode && (
              <p className="mt-2">
                Ou use o código: <span className="font-mono text-base font-bold tracking-widest text-fg">{chip.pairingCode}</span>
              </p>
            )}
          </div>
        </div>
      )}

      {owner && chip.status !== 'open' && (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            connect.mutate(true);
          }}
        >
          <Field label="Conectar por código (sem câmera)" hint="Número do chip com DDD" className="min-w-56">
            {(id) => <Input id={id} inputMode="tel" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="(11) 98888-7777" />}
          </Field>
          <Button type="submit" size="sm" disabled={!number} loading={connect.isPending}>
            Gerar código
          </Button>
        </form>
      )}

      <div className="mt-4 grid gap-3 border-t border-line pt-4 sm:grid-cols-3">
        <div className="flex items-center gap-3">
          <Toggle checked={chip.sendingEnabled} disabled={!owner} onChange={(v) => patch.mutate({ sendingEnabled: v })} label="Disparo automático por este chip" />
          <div>
            <p className="text-sm font-semibold">Disparo automático</p>
            <p className="text-xs text-subtle-fg">{chip.sendingEnabled ? 'fluxos saem por este chip' : 'pausado: só mensagens manuais'}</p>
          </div>
        </div>
        <Field label={`Limite de fluxos por dia (hoje: ${chip.sentToday})`} hint="Padrão 1.000">
          {(id) => <Input id={id} type="number" min={0} value={cap} disabled={!owner} onChange={(e) => setCap(e.target.value)} onBlur={() => Number(cap) !== chip.dailyCap && patch.mutate({ dailyCap: Number(cap) })} />}
        </Field>
        <Field label="Segundos entre um fluxo e o próximo" hint="Padrão 3,5 s. Até 5 leads recebendo ao mesmo tempo por chip">
          {(id) => (
            <Input
              id={id}
              type="number"
              min={0}
              step={0.5}
              inputMode="decimal"
              value={gap}
              disabled={!owner}
              onChange={(e) => setGap(e.target.value)}
              onBlur={() => gap !== '' && Number.isFinite(Number(gap)) && Number(gap) !== chip.minGapSeconds && patch.mutate({ minGapSeconds: Number(gap) })}
            />
          )}
        </Field>
      </div>
    </Card>
  );
}

export function ChipsPage() {
  const { expert, can } = useApp();
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ['instances'],
    queryFn: () => api.get<{ instances: Instance[] }>('/instances'),
    refetchInterval: (query) => (query.state.data?.instances.some((i) => i.status !== 'open') ? 3_000 : 20_000),
  });
  const chips = (q.data?.instances ?? []).filter((i) => expert === 'all' || i.expertId === expert);
  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6">
      <PageHeader
        title="Chips (WhatsApp)"
        description="Os números dos experts conectados pela Evolution API. Desconectou? Gere o QR e leia com o celular."
        actions={
          can('admin', 'dono') && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setOpen(true)}>
              Novo chip
            </Button>
          )
        }
      />
      {q.isLoading && <Spinner />}
      <ErrorBox error={q.error} />
      {q.data && chips.length === 0 && <Empty icon={<Smartphone className="size-8" />} title="Nenhum chip conectado" />}
      <div className="flex flex-col gap-3">
        {chips.map((c) => (
          <ChipCard key={c.id} chip={c} />
        ))}
      </div>
      <NewChipModal open={open} onClose={() => setOpen(false)} />
    </div>
  );
}

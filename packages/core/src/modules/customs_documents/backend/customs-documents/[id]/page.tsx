"use client"

import * as React from 'react'
import Link from 'next/link'
import { useT } from '@open-mercato/shared/lib/i18n/context'
import { Page, PageBody } from '@open-mercato/ui/backend/Page'
import { apiCall } from '@open-mercato/ui/backend/utils/apiCall'
import { flash } from '@open-mercato/ui/backend/FlashMessages'
import { ErrorMessage, LoadingMessage } from '@open-mercato/ui/backend/detail'
import { useGuardedMutation } from '@open-mercato/ui/backend/injection/useGuardedMutation'
import { useAppEvent } from '@open-mercato/ui/backend/injection/useAppEvent'
import { Badge } from '@open-mercato/ui/primitives/badge'
import { Button } from '@open-mercato/ui/primitives/button'
import { Card, CardContent, CardHeader, CardTitle } from '@open-mercato/ui/primitives/card'
import { Input } from '@open-mercato/ui/primitives/input'
import { Label } from '@open-mercato/ui/primitives/label'
import { Separator } from '@open-mercato/ui/primitives/separator'
import { AlertCircle, CheckCircle2, Download, FileText, Info, PlusCircle, RefreshCcw, ScanText, ShieldCheck, X } from 'lucide-react'
import { classifyCustomsDocumentFileName } from '../../../lib/batchDocuments'

type DocumentKind = 'bill_of_lading' | 'commercial_invoice' | 'packing_list' | 'other'

type CustomsCase = {
  id: string
  reference: string
  status: 'uploaded' | 'processing' | 'review_required' | 'classified' | 'approved' | 'failed'
  finalConfidence?: string | null
  createdAt: string
  updatedAt: string
}

type CustomsDocument = {
  id: string
  caseId: string
  attachmentId: string
  kind: DocumentKind | 'other'
  status: string
  fileName?: string | null
  mimeType?: string | null
  hasContent: boolean
  contentPreview?: string | null
}

type ConsistencyCheck = {
  id: string
  field: string
  sourceA: string
  sourceB: string
  valueA?: string | null
  valueB?: string | null
  status: 'pass' | 'warning' | 'fail' | 'missing_source'
  message?: string | null
}

type LineItem = {
  id: string
  caseId: string
  description: string
  quantity?: string | null
  grossWeightKg?: string | null
  netWeightKg?: string | null
  invoiceHsCode?: string | null
  status: 'pending' | 'candidates_ready' | 'classified'
  selectedDecision?: HsDecision | null
}

type HsDecision = {
  id: string
  lineItemId: string
  caseId: string
  candidateId?: string | null
  selectedHsCode: string
  selectedDescription?: string | null
  confidenceScore?: string | null
  confidenceBand: 'low' | 'medium' | 'high'
  note?: string | null
  createdAt: string
}

type HsCandidate = {
  id: string
  lineItemId: string
  hsCode: string
  description: string
  score: string
  explanation: string
  sourceBreakdown?: Record<string, unknown> | null
}

type AttachmentUploadResponse = {
  ok: true
  item: {
    id: string
    fileName: string
    content?: string | null
  }
}

type AttachDocumentsResponse = {
  ids: string[]
  items: CustomsDocument[]
}

type EnrichmentResponse = {
  hsCode: string
  date: string
  language: string
  source: 'live' | 'cached' | 'error'
  summary?: {
    measureCount?: number
    taxCount?: number
    dutyExpressions?: string[]
    supplementaryUnits?: string[]
  } | null
  error?: string | null
}

const ENTITY_ID = 'customs_documents:customs_case'
const ALL_DOCUMENT_KINDS: DocumentKind[] = ['commercial_invoice', 'bill_of_lading', 'packing_list', 'other']

type ProcessResult = {
  totalItems: number
  failChecks: number
  warnChecks: number
  passChecks: number
}

const CONSISTENCY_ACTION_KEYS: Record<string, string> = {
  fail: 'customs_documents.consistency.action.fail',
  warning: 'customs_documents.consistency.action.warning',
  missing_source: 'customs_documents.consistency.action.missing_source',
}

type WorkflowStep = 'upload' | 'process' | 'review' | 'select'

function resolveWorkflowStep(
  caseStatus: CustomsCase['status'],
  hasDocuments: boolean,
  hasChecks: boolean,
  allClassified: boolean,
): WorkflowStep {
  if (!hasDocuments) return 'upload'
  if (!hasChecks) return 'process'
  if (!allClassified) return 'review'
  return 'select'
}

function currentLocalDate(): string {
  const now = new Date()
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 10)
}

function formatMaybe(value: string | null | undefined, empty: string): string {
  return value && value.trim().length > 0 ? value : empty
}

export default function CustomsCaseDetailPage({ params }: { params?: { id?: string } }) {
  const t = useT()
  const caseId = params?.id ?? ''
  const { runMutation } = useGuardedMutation<Record<string, unknown>>({
    contextId: 'customs_documents.case_detail',
  })
  const [customsCase, setCustomsCase] = React.useState<CustomsCase | null>(null)
  const [documents, setDocuments] = React.useState<CustomsDocument[]>([])
  const [checks, setChecks] = React.useState<ConsistencyCheck[]>([])
  const [lineItems, setLineItems] = React.useState<LineItem[]>([])
  const [candidatesByLineItem, setCandidatesByLineItem] = React.useState<Record<string, HsCandidate[]>>({})
  const [enrichmentByCandidate, setEnrichmentByCandidate] = React.useState<Record<string, EnrichmentResponse>>({})
  const [pendingFiles, setPendingFiles] = React.useState<Array<{ file: File; kind: DocumentKind }>>([])
  const [isLoading, setIsLoading] = React.useState(true)
  const [isProcessing, setIsProcessing] = React.useState(false)
  const [isUploading, setIsUploading] = React.useState(false)
  const [notFound, setNotFound] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [pendingSelectionId, setPendingSelectionId] = React.useState<string | null>(null)
  const [lastProcessResult, setLastProcessResult] = React.useState<ProcessResult | null>(null)
  const [manualHsLineItemId, setManualHsLineItemId] = React.useState<string | null>(null)
  const [manualHsCode, setManualHsCode] = React.useState('')
  const [manualHsDesc, setManualHsDesc] = React.useState('')
  const [manualHsNote, setManualHsNote] = React.useState('')
  const [isSubmittingManualHs, setIsSubmittingManualHs] = React.useState(false)
  const [showAddLineItem, setShowAddLineItem] = React.useState(false)
  const [newLineItemDesc, setNewLineItemDesc] = React.useState('')
  const [newLineItemInvoiceHs, setNewLineItemInvoiceHs] = React.useState('')
  const [isAddingLineItem, setIsAddingLineItem] = React.useState(false)
  const [pendingApprove, setPendingApprove] = React.useState(false)
  const [isApproving, setIsApproving] = React.useState(false)
  const enrichmentPendingRef = React.useRef(new Set<string>())

  // Real-time refresh: reload case data when processing events arrive
  useAppEvent('customs_documents.document.parsed', (event) => {
    const payload = event.payload as { caseId?: string } | undefined
    if (!payload?.caseId || payload.caseId === customsCase?.id) {
      void load()
    }
  })

  useAppEvent('customs_documents.case.consistency_checked', (event) => {
    const payload = event.payload as { caseId?: string } | undefined
    if (!payload?.caseId || payload.caseId === customsCase?.id) {
      void load()
    }
  })

  useAppEvent('customs_documents.line_item.hs_selected', (event) => {
    const payload = event.payload as { caseId?: string } | undefined
    if (!payload?.caseId || payload.caseId === customsCase?.id) {
      void load()
    }
  })

  useAppEvent('customs_documents.case.approved', (event) => {
    const payload = event.payload as { caseId?: string } | undefined
    if (!payload?.caseId || payload.caseId === customsCase?.id) {
      void load()
    }
  })

  const loadCandidates = React.useCallback(async (items: LineItem[]) => {
    const entries = await Promise.all(items.map(async (item) => {
      const call = await apiCall<{ lineItem: LineItem; items: HsCandidate[] }>(
        `/api/customs_documents/line-items/${encodeURIComponent(item.id)}/candidates`,
        undefined,
        { fallback: { lineItem: item, items: [] } },
      )
      return [item.id, call.ok ? (call.result?.items ?? []) : []] as const
    }))
    setCandidatesByLineItem(Object.fromEntries(entries))
  }, [])

  const load = React.useCallback(async () => {
    if (!caseId) return
    setIsLoading(true)
    setError(null)
    const [caseCall, documentsCall, checksCall, lineItemsCall] = await Promise.all([
      apiCall<CustomsCase>(`/api/customs_documents/cases/${encodeURIComponent(caseId)}`, undefined, { fallback: null }),
      apiCall<{ items: CustomsDocument[] }>(`/api/customs_documents/cases/${encodeURIComponent(caseId)}/documents`, undefined, { fallback: { items: [] } }),
      apiCall<{ items: ConsistencyCheck[] }>(`/api/customs_documents/cases/${encodeURIComponent(caseId)}/consistency`, undefined, { fallback: { items: [] } }),
      apiCall<{ items: LineItem[] }>(`/api/customs_documents/cases/${encodeURIComponent(caseId)}/line-items`, undefined, { fallback: { items: [] } }),
    ])
    if (!caseCall.ok || !caseCall.result) {
      setNotFound(true)
      setIsLoading(false)
      return
    }
    if (!documentsCall.ok || !checksCall.ok || !lineItemsCall.ok) {
      setError(t('customs_documents.detail.errors.load'))
    }
    const loadedLineItems = lineItemsCall.result?.items ?? []
    setCustomsCase(caseCall.result)
    setDocuments(documentsCall.result?.items ?? [])
    setChecks(checksCall.result?.items ?? [])
    setLineItems(loadedLineItems)
    await loadCandidates(loadedLineItems)
    setNotFound(false)
    setIsLoading(false)
  }, [caseId, loadCandidates, t])

  React.useEffect(() => {
    void load()
  }, [load])

  const addPendingFiles = React.useCallback((fileList: FileList | null) => {
    const picked = Array.from(fileList ?? [])
      .filter((f) => f.name.toLowerCase().endsWith('.pdf'))
      .map((file) => ({
        file,
        kind: (classifyCustomsDocumentFileName(file.name) ?? 'other') as DocumentKind,
      }))
    setPendingFiles((prev) => [...prev, ...picked])
  }, [])

  const uploadAttachAndProcess = React.useCallback(async () => {
    if (!pendingFiles.length) return
    setIsUploading(true)
    try {
      // 1. Upload each file to the attachments service
      const uploaded = await runMutation({
        context: { resourceKind: 'customs_documents.document', operation: 'create', caseId },
        mutationPayload: { count: pendingFiles.length },
        operation: async () => {
          return Promise.all(pendingFiles.map(async ({ file, kind }) => {
            const form = new FormData()
            form.set('entityId', ENTITY_ID)
            form.set('recordId', caseId)
            form.set('fieldKey', kind)
            form.set('file', file)
            const call = await apiCall<AttachmentUploadResponse>(
              '/api/attachments',
              { method: 'POST', body: form },
              { fallback: null },
            )
            if (!call.ok || !call.result?.item?.id) throw new Error(t('customs_documents.detail.errors.upload'))
            return { attachmentId: call.result.item.id, kind }
          }))
        },
      })

      // 2. Attach documents to the case
      const attached = await runMutation({
        context: { resourceKind: 'customs_documents.document', operation: 'create', caseId },
        mutationPayload: { documents: uploaded },
        operation: async () => {
          const call = await apiCall<AttachDocumentsResponse>(
            `/api/customs_documents/cases/${encodeURIComponent(caseId)}/documents`,
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ documents: uploaded }) },
            { fallback: null },
          )
          if (!call.ok) throw new Error(t('customs_documents.detail.errors.attach'))
          return call.result
        },
      })

      setPendingFiles([])
      const items = attached?.items ?? []
      const withContent = items.filter((item) => item.hasContent)
      const needsReview = items.filter((item) => !item.hasContent)
      if (withContent.length > 0) {
        const kindLabels = withContent.map((item) => t(`customs_documents.documentKind.${item.kind}`)).join(', ')
        const reviewNote = needsReview.length > 0 ? ` · ${needsReview.length} ${t('customs_documents.detail.messages.ocrNeedsReview')}` : ''
        flash(`${t('customs_documents.detail.messages.ocrRead')}: ${kindLabels}${reviewNote}`, 'success')
      } else {
        flash(t('customs_documents.detail.messages.ocrFailed'), 'warning')
      }

      // 3. Auto-process (OCR → consistency checks → HS candidates)
      setIsUploading(false)
      setIsProcessing(true)
      const processed = await runMutation({
        context: { resourceKind: 'customs_documents.case', operation: 'custom', caseId },
        mutationPayload: { caseId },
        operation: async () => {
          const call = await apiCall<{ lineItems: LineItem[]; consistencyChecks: ConsistencyCheck[] }>(
            `/api/customs_documents/cases/${encodeURIComponent(caseId)}/process`,
            { method: 'POST' },
            { fallback: null },
          )
          if (!call.ok || !call.result) throw new Error(t('customs_documents.detail.errors.process'))
          return call.result
        },
      })
      setLineItems(processed.lineItems)
      setChecks(processed.consistencyChecks)
      await loadCandidates(processed.lineItems)
      const failChecks = processed.consistencyChecks.filter((c) => c.status === 'fail').length
      const warnChecks = processed.consistencyChecks.filter((c) => c.status === 'warning').length
      const passChecks = processed.consistencyChecks.filter((c) => c.status === 'pass').length
      setLastProcessResult({ totalItems: processed.lineItems.length, failChecks, warnChecks, passChecks })
      if (failChecks > 0) {
        flash(`${t('customs_documents.detail.messages.processed')} — ${failChecks} ${t('customs_documents.detail.messages.checksNeedReview')}`, 'warning')
      } else if (warnChecks > 0) {
        flash(`${t('customs_documents.detail.messages.processed')} — ${warnChecks} ${t('customs_documents.detail.messages.checksWarning')}`, 'success')
      } else {
        flash(`${t('customs_documents.detail.messages.processed')} — ${t('customs_documents.detail.messages.checksAllPassed')}`, 'success')
      }
      await load()
    } catch (err) {
      flash(err instanceof Error ? err.message : t('customs_documents.detail.errors.attach'), 'error')
    } finally {
      setIsUploading(false)
      setIsProcessing(false)
    }
  }, [pendingFiles, caseId, runMutation, load, loadCandidates, t])

  const enrichCandidate = React.useCallback(async (candidate: HsCandidate, notify = true) => {
    if (enrichmentPendingRef.current.has(candidate.id)) return
    enrichmentPendingRef.current.add(candidate.id)
    try {
      const payload = { hsCode: candidate.hsCode, date: currentLocalDate(), language: 'PL' }
      const result = await runMutation({
        context: {
          resourceKind: 'customs_documents.hs_measure_cache',
          operation: 'custom',
          hsCode: candidate.hsCode,
        },
        mutationPayload: payload,
        operation: async () => {
          const call = await apiCall<EnrichmentResponse>(
            '/api/customs_documents/reference/isztar4/enrich',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
            },
            { fallback: null },
          )
          if (!call.ok && !call.result) throw new Error(t('customs_documents.detail.errors.enrich'))
          return call.result ?? {
            hsCode: candidate.hsCode,
            date: payload.date,
            language: payload.language,
            source: 'error' as const,
            error: t('customs_documents.detail.errors.enrich'),
          }
        },
      })
      setEnrichmentByCandidate((current) => ({ ...current, [candidate.id]: result }))
      if (notify) {
        flash(t('customs_documents.detail.messages.enriched'), result.source === 'error' ? 'error' : 'success')
      }
    } catch (error) {
      if (notify) {
        flash(error instanceof Error ? error.message : t('customs_documents.detail.errors.enrich'), 'error')
      }
    } finally {
      enrichmentPendingRef.current.delete(candidate.id)
    }
  }, [runMutation, t])

  React.useEffect(() => {
    const topCandidates = Object.values(candidatesByLineItem)
      .map((items) => items[0])
      .filter((candidate): candidate is HsCandidate => !!candidate)
    for (const candidate of topCandidates) {
      if (!enrichmentByCandidate[candidate.id] && !enrichmentPendingRef.current.has(candidate.id)) {
        void enrichCandidate(candidate, false)
      }
    }
  }, [candidatesByLineItem, enrichCandidate, enrichmentByCandidate])

  const selectCandidate = React.useCallback(async (candidate: HsCandidate) => {
    setPendingSelectionId(null)
    try {
      const decision = await runMutation({
        context: {
          resourceKind: 'customs_documents.line_item',
          operation: 'custom',
          lineItemId: candidate.lineItemId,
        },
        mutationPayload: { candidateId: candidate.id },
        operation: async () => {
          const call = await apiCall<HsDecision>(
            `/api/customs_documents/line-items/${encodeURIComponent(candidate.lineItemId)}/select-hs`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ candidateId: candidate.id }),
            },
            { fallback: null },
          )
          if (!call.ok) throw new Error(t('customs_documents.detail.errors.select'))
          return call.result
        },
      })
      setLineItems((current) => current.map((item) => (
        item.id === candidate.lineItemId
          ? { ...item, status: 'classified', selectedDecision: decision }
          : item
      )))
      flash(`${t('customs_documents.detail.messages.selected')}: ${candidate.hsCode} — ${candidate.description}`, 'success')
      await load()
    } catch (error) {
      flash(error instanceof Error ? error.message : t('customs_documents.detail.errors.select'), 'error')
    }
  }, [load, runMutation, t])

  const submitManualHs = React.useCallback(async (lineItemId: string) => {
    if (!manualHsCode.trim()) return
    setIsSubmittingManualHs(true)
    try {
      const decision = await runMutation({
        context: { resourceKind: 'customs_documents.line_item', operation: 'custom', lineItemId },
        mutationPayload: { hsCode: manualHsCode, description: manualHsDesc, note: manualHsNote },
        operation: async () => {
          const call = await apiCall<HsDecision>(
            `/api/customs_documents/line-items/${encodeURIComponent(lineItemId)}/select-hs`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                hsCode: manualHsCode.trim(),
                description: manualHsDesc.trim() || undefined,
                note: manualHsNote.trim() || undefined,
              }),
            },
            { fallback: null },
          )
          if (!call.ok) throw new Error(t('customs_documents.detail.errors.submitHs'))
          return call.result
        },
      })
      setLineItems((current) => current.map((item) => (
        item.id === lineItemId ? { ...item, status: 'classified', selectedDecision: decision } : item
      )))
      setManualHsLineItemId(null)
      setManualHsCode('')
      setManualHsDesc('')
      setManualHsNote('')
      flash(`${t('customs_documents.detail.messages.selected')}: ${manualHsCode.trim()}`, 'success')
      await load()
    } catch (error) {
      flash(error instanceof Error ? error.message : t('customs_documents.detail.errors.submitHs'), 'error')
    } finally {
      setIsSubmittingManualHs(false)
    }
  }, [manualHsCode, manualHsDesc, manualHsNote, runMutation, load, t])

  const addLineItem = React.useCallback(async () => {
    if (!newLineItemDesc.trim()) return
    setIsAddingLineItem(true)
    try {
      const lineItem = await runMutation({
        context: { resourceKind: 'customs_documents.line_item', operation: 'create', caseId },
        mutationPayload: { description: newLineItemDesc },
        operation: async () => {
          const call = await apiCall<LineItem>(
            `/api/customs_documents/cases/${encodeURIComponent(caseId)}/line-items`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                description: newLineItemDesc.trim(),
                invoiceHsCode: newLineItemInvoiceHs.trim() || undefined,
              }),
            },
            { fallback: null },
          )
          if (!call.ok) throw new Error(t('customs_documents.detail.errors.addLineItem'))
          return call.result
        },
      })
      setShowAddLineItem(false)
      setNewLineItemDesc('')
      setNewLineItemInvoiceHs('')
      flash(t('customs_documents.detail.messages.lineItemAdded'), 'success')
      await load()
      if (lineItem) {
        await loadCandidates([lineItem, ...lineItems])
      }
    } catch (error) {
      flash(error instanceof Error ? error.message : t('customs_documents.detail.errors.addLineItem'), 'error')
    } finally {
      setIsAddingLineItem(false)
    }
  }, [caseId, newLineItemDesc, newLineItemInvoiceHs, runMutation, load, loadCandidates, lineItems, t])

  const approveCase = React.useCallback(async () => {
    setPendingApprove(false)
    setIsApproving(true)
    try {
      await runMutation({
        context: { resourceKind: 'customs_documents.case', operation: 'custom', caseId },
        mutationPayload: { caseId },
        operation: async () => {
          const call = await apiCall<{ id: string; status: string }>(
            `/api/customs_documents/cases/${encodeURIComponent(caseId)}/approve`,
            { method: 'POST' },
            { fallback: null },
          )
          if (!call.ok) throw new Error(t('customs_documents.detail.errors.approve'))
          return call.result
        },
      })
      flash(t('customs_documents.detail.messages.approved'), 'success')
      await load()
    } catch (error) {
      flash(error instanceof Error ? error.message : t('customs_documents.detail.errors.approve'), 'error')
    } finally {
      setIsApproving(false)
    }
  }, [caseId, runMutation, load, t])

  if (isLoading) {
    return (
      <Page>
        <PageBody>
          <LoadingMessage label={t('customs_documents.detail.loading')} />
        </PageBody>
      </Page>
    )
  }

  if (notFound || !customsCase) {
    return (
      <Page>
        <PageBody>
          <ErrorMessage
            label={t('customs_documents.detail.errors.notFound')}
            action={<Button asChild type="button" variant="outline"><Link href="/backend/customs-documents">{t('customs_documents.detail.actions.back')}</Link></Button>}
          />
        </PageBody>
      </Page>
    )
  }

  const allClassified = lineItems.length > 0 && lineItems.every((item) => item.status === 'classified')
  const currentStep = resolveWorkflowStep(customsCase.status, documents.length > 0, checks.length > 0, allClassified)
  const WORKFLOW_STEPS: Array<{ id: WorkflowStep; labelKey: string }> = [
    { id: 'upload', labelKey: 'customs_documents.workflow.step.upload' },
    { id: 'process', labelKey: 'customs_documents.workflow.step.process' },
    { id: 'review', labelKey: 'customs_documents.workflow.step.review' },
    { id: 'select', labelKey: 'customs_documents.workflow.step.select' },
  ]
  const stepOrder: WorkflowStep[] = ['upload', 'process', 'review', 'select']

  return (
    <Page>
      <PageBody>
        <div className="space-y-4">
          {error ? <ErrorMessage label={error} /> : null}

          {/* Workflow progress indicator */}
          <div className="flex items-center gap-0 rounded-lg border bg-card px-4 py-3">
            {WORKFLOW_STEPS.map((step, idx) => {
              const stepIdx = stepOrder.indexOf(step.id)
              const currentIdx = stepOrder.indexOf(currentStep)
              const isDone = stepIdx < currentIdx
              const isActive = step.id === currentStep
              return (
                <React.Fragment key={step.id}>
                  <div className={`flex items-center gap-1.5 text-sm font-medium ${isActive ? 'text-foreground' : isDone ? 'text-emerald-600' : 'text-muted-foreground'}`}>
                    {isDone ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    ) : (
                      <span className={`flex h-5 w-5 items-center justify-center rounded-full text-xs ${isActive ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground'}`}>
                        {idx + 1}
                      </span>
                    )}
                    <span className="hidden sm:inline">{t(step.labelKey)}</span>
                  </div>
                  {idx < WORKFLOW_STEPS.length - 1 ? (
                    <div className={`mx-2 h-px flex-1 ${stepIdx < stepOrder.indexOf(currentStep) ? 'bg-emerald-300' : 'bg-border'}`} />
                  ) : null}
                </React.Fragment>
              )
            })}
          </div>

          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <CardTitle>{customsCase.reference}</CardTitle>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge variant={customsCase.status === 'review_required' ? 'destructive' : customsCase.status === 'classified' ? 'default' : 'outline'}>
                      {t(`customs_documents.status.${customsCase.status}`)}
                    </Badge>
                    {customsCase.finalConfidence ? (
                      <span className="text-muted-foreground">{t('customs_documents.detail.confidence')}: {customsCase.finalConfidence}</span>
                    ) : null}
                  </div>
                  <p className="text-sm text-muted-foreground">{t(`customs_documents.status.guidance.${customsCase.status}`)}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button asChild type="button" variant="outline">
                    <a href={`/api/customs_documents/cases/${encodeURIComponent(caseId)}/export?format=winsad`}>
                      <Download className="h-4 w-4" />
                      {t('customs_documents.detail.actions.export')}
                    </a>
                  </Button>
                  {customsCase.status !== 'approved' && customsCase.status !== 'failed' ? (
                    pendingApprove ? (
                      <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-sm">
                        <span className="font-medium text-emerald-800">{t('customs_documents.detail.approve.confirm')}</span>
                        <Button type="button" size="sm" className="h-6 bg-emerald-700 hover:bg-emerald-800" onClick={() => { void approveCase() }} disabled={isApproving}>
                          {isApproving ? t('customs_documents.detail.actions.approving') : t('customs_documents.detail.actions.confirmYes')}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" className="h-6" onClick={() => setPendingApprove(false)}>
                          {t('customs_documents.detail.actions.confirmCancel')}
                        </Button>
                      </div>
                    ) : (
                      <Button type="button" variant="outline" onClick={() => setPendingApprove(true)} disabled={isApproving}>
                        <ShieldCheck className="h-4 w-4" />
                        {t('customs_documents.detail.actions.approve')}
                      </Button>
                    )
                  ) : null}
                </div>
              </div>
            </CardHeader>
          </Card>

          {/* Process result summary banner */}
          {lastProcessResult ? (
            <div className={`rounded-lg border p-4 text-sm ${lastProcessResult.failChecks > 0 ? 'border-amber-300 bg-amber-50' : 'border-emerald-200 bg-emerald-50'}`}>
              <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2 font-medium">
                  {lastProcessResult.failChecks > 0 ? (
                    <AlertCircle className="h-4 w-4 text-amber-600" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  )}
                  {t('customs_documents.detail.processResult.title')}: {lastProcessResult.totalItems} {t('customs_documents.detail.processResult.lineItems')}
                </div>
                {lastProcessResult.failChecks > 0 ? (
                  <span className="text-amber-700">{lastProcessResult.failChecks} {t('customs_documents.detail.processResult.fails')}</span>
                ) : null}
                {lastProcessResult.warnChecks > 0 ? (
                  <span className="text-amber-600">{lastProcessResult.warnChecks} {t('customs_documents.detail.processResult.warnings')}</span>
                ) : null}
                {lastProcessResult.passChecks > 0 ? (
                  <span className="text-emerald-700">{lastProcessResult.passChecks} {t('customs_documents.detail.processResult.passed')}</span>
                ) : null}
                {lastProcessResult.failChecks > 0 ? (
                  <span className="text-amber-700">{t('customs_documents.detail.processResult.reviewAction')}</span>
                ) : (
                  <span className="text-emerald-700">{t('customs_documents.detail.processResult.selectAction')}</span>
                )}
              </div>
            </div>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-2">
            {/* Unified documents card — listing + upload */}
            <Card>
              <CardHeader>
                <CardTitle>{t('customs_documents.detail.documents.title')}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {documents.length === 0 && pendingFiles.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('customs_documents.detail.documents.empty')}</p>
                ) : null}

                {/* Attached documents */}
                {documents.map((document) => (
                  <div key={document.id} className={`rounded-lg border p-3 ${!document.hasContent ? 'border-amber-200 bg-amber-50/50' : ''}`}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="font-medium">{formatMaybe(document.fileName, document.attachmentId)}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          <span>{t(`customs_documents.documentKind.${document.kind}`)}</span>
                          <span>·</span>
                          {document.hasContent ? (
                            <span className="flex items-center gap-1 text-emerald-700">
                              <ScanText className="h-3 w-3" />
                              {t('customs_documents.detail.documents.ocrDone')}
                            </span>
                          ) : (
                            <span className="flex items-center gap-1 text-amber-600">
                              <AlertCircle className="h-3 w-3" />
                              {t('customs_documents.detail.documents.ocrFailed')}
                            </span>
                          )}
                        </div>
                      </div>
                      <Badge variant={document.hasContent ? 'default' : 'outline'} className={!document.hasContent ? 'border-amber-300 text-amber-700' : ''}>
                        {document.hasContent ? t('customs_documents.detail.documents.hasContent') : t('customs_documents.detail.documents.needsReview')}
                      </Badge>
                    </div>
                    {document.contentPreview ? <p className="mt-2 line-clamp-2 text-xs text-muted-foreground">{document.contentPreview}</p> : null}
                  </div>
                ))}

                {/* Pending files — waiting to be uploaded */}
                {pendingFiles.length > 0 ? (
                  <div className="space-y-2 rounded-lg border border-dashed p-3">
                    {pendingFiles.map((pending, idx) => (
                      <div key={idx} className="flex items-center gap-2 text-sm">
                        <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate text-muted-foreground">{pending.file.name}</span>
                        <select
                          value={pending.kind}
                          onChange={(e) => setPendingFiles((prev) => prev.map((p, i) => i === idx ? { ...p, kind: e.target.value as DocumentKind } : p))}
                          className="rounded border bg-background px-1.5 py-0.5 text-xs"
                        >
                          {ALL_DOCUMENT_KINDS.map((k) => (
                            <option key={k} value={k}>{t(`customs_documents.documentKind.${k}`)}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                          onClick={() => setPendingFiles((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                    <div className="flex items-center gap-2 pt-1">
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => { void uploadAttachAndProcess() }}
                        disabled={isUploading || isProcessing}
                      >
                        {isUploading ? (
                          <><ScanText className="h-3.5 w-3.5 animate-pulse" />{t('customs_documents.detail.actions.analyzing')}</>
                        ) : isProcessing ? (
                          <><ScanText className="h-3.5 w-3.5 animate-pulse" />{t('customs_documents.detail.actions.processing')}</>
                        ) : (
                          <>{t('customs_documents.detail.actions.uploadAndAttach')}</>
                        )}
                      </Button>
                      <button
                        type="button"
                        className="text-xs text-muted-foreground hover:text-foreground"
                        onClick={() => setPendingFiles([])}
                      >
                        {t('customs_documents.detail.actions.confirmCancel')}
                      </button>
                    </div>
                  </div>
                ) : null}

                {/* File picker */}
                <label className="flex cursor-pointer items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
                  <PlusCircle className="h-4 w-4" />
                  <span>{t('customs_documents.detail.actions.uploadAndAttach')}</span>
                  <input
                    type="file"
                    accept=".pdf,application/pdf"
                    multiple
                    className="sr-only"
                    onChange={(e) => addPendingFiles(e.target.files)}
                  />
                </label>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  {t('customs_documents.detail.consistency.title')}
                  {checks.filter((c) => c.status === 'fail').length > 0 ? (
                    <Badge variant="destructive">{checks.filter((c) => c.status === 'fail').length} {t('customs_documents.detail.consistency.failCount')}</Badge>
                  ) : checks.some((c) => c.status === 'pass') ? (
                    <Badge variant="default" className="bg-emerald-600">{t('customs_documents.detail.consistency.allPassed')}</Badge>
                  ) : null}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {checks.length === 0 ? <p className="text-sm text-muted-foreground">{t('customs_documents.detail.consistency.empty')}</p> : null}
                {checks.map((check) => {
                  const actionKey = CONSISTENCY_ACTION_KEYS[check.status]
                  const isFail = check.status === 'fail'
                  const isWarn = check.status === 'warning'
                  return (
                    <div key={check.id} className={`rounded-lg border p-3 ${isFail ? 'border-red-200 bg-red-50/50' : isWarn ? 'border-amber-200 bg-amber-50/50' : ''}`}>
                      <div className="flex items-center justify-between gap-3">
                        <div className="font-medium text-sm">{t(`customs_documents.consistency.field.${check.field}`) || check.field}</div>
                        <Badge variant={check.status === 'pass' ? 'default' : check.status === 'fail' ? 'destructive' : 'outline'} className={check.status === 'pass' ? 'bg-emerald-600' : ''}>
                          {t(`customs_documents.consistency.${check.status}`)}
                        </Badge>
                      </div>
                      <div className="mt-2 grid gap-2 text-sm md:grid-cols-2">
                        <div><span className="text-muted-foreground">{check.sourceA}: </span><span className={isFail ? 'font-medium text-red-700' : ''}>{formatMaybe(check.valueA, t('customs_documents.common.empty'))}</span></div>
                        <div><span className="text-muted-foreground">{check.sourceB}: </span><span className={isFail ? 'font-medium text-red-700' : ''}>{formatMaybe(check.valueB, t('customs_documents.common.empty'))}</span></div>
                      </div>
                      {check.message ? <p className="mt-2 text-xs text-muted-foreground">{check.message}</p> : null}
                      {actionKey ? (
                        <p className={`mt-2 flex items-center gap-1 text-xs font-medium ${isFail ? 'text-red-700' : 'text-amber-700'}`}>
                          <Info className="h-3 w-3 shrink-0" />
                          {t(actionKey)}
                        </p>
                      ) : null}
                    </div>
                  )
                })}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>{t('customs_documents.detail.candidates.title')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
              {lineItems.length === 0 ? <p className="text-sm text-muted-foreground">{t('customs_documents.detail.candidates.empty')}</p> : null}
              {lineItems.map((lineItem) => (
                <div key={lineItem.id} className="rounded-xl border p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 font-medium">
                        <FileText className="h-4 w-4" />
                        {lineItem.description}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {t('customs_documents.detail.candidates.quantity')}: {formatMaybe(lineItem.quantity, t('customs_documents.common.empty'))}
                        {' · '}
                        {t('customs_documents.detail.candidates.grossWeight')}: {formatMaybe(lineItem.grossWeightKg, t('customs_documents.common.empty'))}
                        {' · '}
                        {t('customs_documents.detail.candidates.invoiceHs')}: {formatMaybe(lineItem.invoiceHsCode, t('customs_documents.common.empty'))}
                      </div>
                    </div>
                    <Badge variant={lineItem.status === 'classified' ? 'default' : 'outline'}>
                      {t(`customs_documents.lineItemStatus.${lineItem.status}`)}
                    </Badge>
                  </div>

                  <Separator className="my-4" />

                  {lineItem.selectedDecision ? (
                    <div data-testid="customs-selected-hs-decision" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-950">
                      <div className="flex flex-wrap items-center gap-2 font-medium">
                        <CheckCircle2 className="h-4 w-4" />
                        {t('customs_documents.detail.selectedHs.title')}
                        <span className="font-mono">{lineItem.selectedDecision.selectedHsCode}</span>
                        <Badge variant="outline">{t(`customs_documents.confidenceBand.${lineItem.selectedDecision.confidenceBand}`)}</Badge>
                      </div>
                      {lineItem.selectedDecision.selectedDescription ? (
                        <p className="mt-1 text-xs text-emerald-800">{lineItem.selectedDecision.selectedDescription}</p>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="space-y-3">
                    {(candidatesByLineItem[lineItem.id] ?? []).length === 0 && lineItem.status !== 'pending' ? (
                      <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-700">
                        {t('customs_documents.detail.candidates.noCandidates')}
                      </p>
                    ) : null}
                    {lineItem.status !== 'classified' ? (
                      manualHsLineItemId === lineItem.id ? (
                        <div className="rounded-lg border border-dashed p-3 space-y-2">
                          <div className="text-sm font-medium text-muted-foreground">{t('customs_documents.detail.actions.enterHsManually')}</div>
                          <div className="grid gap-2 sm:grid-cols-2">
                            <div className="space-y-1">
                              <Label className="text-xs">{t('customs_documents.detail.candidates.invoiceHs')}</Label>
                              <Input
                                value={manualHsCode}
                                onChange={(e) => setManualHsCode(e.target.value)}
                                placeholder={t('customs_documents.detail.manualHs.placeholder')}
                                className="h-8 text-sm font-mono"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">{t('customs_documents.detail.candidates.normalizedDescription')}</Label>
                              <Input
                                value={manualHsDesc}
                                onChange={(e) => setManualHsDesc(e.target.value)}
                                placeholder={t('customs_documents.detail.manualHs.descPlaceholder')}
                                className="h-8 text-sm"
                              />
                            </div>
                          </div>
                          <Input
                            value={manualHsNote}
                            onChange={(e) => setManualHsNote(e.target.value)}
                            placeholder={t('customs_documents.detail.manualHs.notePlaceholder')}
                            className="h-8 text-sm"
                          />
                          <div className="flex gap-2">
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => { void submitManualHs(lineItem.id) }}
                              disabled={isSubmittingManualHs || !manualHsCode.trim()}
                            >
                              <ShieldCheck className="h-3.5 w-3.5" />
                              {t('customs_documents.detail.actions.submitHs')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => { setManualHsLineItemId(null); setManualHsCode(''); setManualHsDesc(''); setManualHsNote('') }}
                            >
                              {t('customs_documents.detail.actions.confirmCancel')}
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                          onClick={() => { setManualHsLineItemId(lineItem.id); setManualHsCode(''); setManualHsDesc(''); setManualHsNote('') }}
                        >
                          {t('customs_documents.detail.actions.enterHsManually')}
                        </button>
                      )
                    ) : null}
                    {(candidatesByLineItem[lineItem.id] ?? []).map((candidate) => {
                      const enrichment = enrichmentByCandidate[candidate.id]
                      const detectedLanguage = typeof candidate.sourceBreakdown?.detectedLanguage === 'string'
                        ? candidate.sourceBreakdown.detectedLanguage
                        : null
                      const translatedGoodsDescription = typeof candidate.sourceBreakdown?.translatedGoodsDescription === 'string'
                        ? candidate.sourceBreakdown.translatedGoodsDescription
                        : null
                      const isInvoiceSource = candidate.sourceBreakdown?.invoiceSource === true
                      const isHistoryMatch = candidate.sourceBreakdown?.historyMatch === true
                      return (
                        <div key={candidate.id} className={`rounded-lg border p-3 ${isInvoiceSource ? 'border-blue-200 bg-blue-50/40' : 'bg-muted/20'}`}>
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono font-semibold">{candidate.hsCode}</span>
                                <Badge variant="outline">{t('customs_documents.detail.candidates.score')}: {candidate.score}</Badge>
                                {isInvoiceSource ? <Badge variant="default" className="bg-blue-600">{t('customs_documents.detail.candidates.fromInvoice')}</Badge> : null}
                                {isHistoryMatch ? <Badge variant="outline">{t('customs_documents.detail.candidates.fromHistory')}</Badge> : null}
                                {enrichment ? <Badge variant={enrichment.source === 'live' ? 'default' : 'outline'}>{t(`customs_documents.enrichment.${enrichment.source}`)}</Badge> : null}
                              </div>
                              <p className="text-sm">{candidate.description}</p>
                              <p className="text-xs text-muted-foreground">{candidate.explanation}</p>
                              {translatedGoodsDescription ? (
                                <p className="text-xs text-muted-foreground">
                                  {t('customs_documents.detail.candidates.detectedLanguage')}: {formatMaybe(detectedLanguage, t('customs_documents.common.empty'))}
                                  {' · '}
                                  {t('customs_documents.detail.candidates.normalizedDescription')}: {translatedGoodsDescription}
                                </p>
                              ) : null}
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <Button type="button" variant="outline" size="sm" onClick={() => { void enrichCandidate(candidate) }} title={t('customs_documents.detail.actions.enrichHelp')}>
                                <RefreshCcw className="h-3.5 w-3.5" />
                                {t('customs_documents.detail.actions.enrich')}
                              </Button>
                              {lineItem.status === 'classified' ? (
                                <Button type="button" size="sm" disabled>
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  {t('customs_documents.detail.actions.selectedHs')}
                                </Button>
                              ) : pendingSelectionId === candidate.id ? (
                                <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-sm">
                                  <span className="font-medium text-emerald-800">{t('customs_documents.detail.actions.confirmHs')} {candidate.hsCode}?</span>
                                  <Button type="button" size="sm" className="h-6 bg-emerald-700 hover:bg-emerald-800" onClick={() => { void selectCandidate(candidate) }}>
                                    {t('customs_documents.detail.actions.confirmYes')}
                                  </Button>
                                  <Button type="button" size="sm" variant="ghost" className="h-6" onClick={() => setPendingSelectionId(null)}>
                                    {t('customs_documents.detail.actions.confirmCancel')}
                                  </Button>
                                </div>
                              ) : (
                                <Button type="button" size="sm" onClick={() => setPendingSelectionId(candidate.id)}>
                                  <ShieldCheck className="h-3.5 w-3.5" />
                                  {t('customs_documents.detail.actions.selectHs')}
                                </Button>
                              )}
                            </div>
                          </div>
                          {enrichment ? (
                            <div className="mt-3 rounded-md bg-background p-3 text-xs text-muted-foreground">
                              <div>{t('customs_documents.detail.enrichment.measureCount')}: {enrichment.summary?.measureCount ?? 0}</div>
                              <div>{t('customs_documents.detail.enrichment.taxCount')}: {enrichment.summary?.taxCount ?? 0}</div>
                              {enrichment.summary?.dutyExpressions?.length ? (
                                <div>{t('customs_documents.detail.enrichment.duties')}: {enrichment.summary.dutyExpressions.slice(0, 4).join('; ')}</div>
                              ) : null}
                              {enrichment.error ? <div className="text-destructive">{enrichment.error}</div> : null}
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                </div>
              ))}

              {/* Add line item manually */}
              {showAddLineItem ? (
                <div className="rounded-xl border border-dashed p-4 space-y-3">
                  <div className="font-medium text-sm">{t('customs_documents.detail.actions.addLineItem')}</div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label className="text-xs">{t('customs_documents.detail.addLineItem.descriptionLabel')}</Label>
                      <Input
                        value={newLineItemDesc}
                        onChange={(e) => setNewLineItemDesc(e.target.value)}
                        placeholder={t('customs_documents.detail.addLineItem.descriptionPlaceholder')}
                        className="text-sm"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">{t('customs_documents.detail.addLineItem.invoiceHsLabel')}</Label>
                      <Input
                        value={newLineItemInvoiceHs}
                        onChange={(e) => setNewLineItemInvoiceHs(e.target.value)}
                        placeholder={t('customs_documents.detail.addLineItem.invoiceHsPlaceholder')}
                        className="text-sm font-mono"
                      />
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => { void addLineItem() }}
                      disabled={isAddingLineItem || !newLineItemDesc.trim()}
                    >
                      <PlusCircle className="h-3.5 w-3.5" />
                      {isAddingLineItem ? t('customs_documents.detail.actions.addingLineItem') : t('customs_documents.detail.actions.addLineItem')}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => { setShowAddLineItem(false); setNewLineItemDesc(''); setNewLineItemInvoiceHs('') }}>
                      {t('customs_documents.detail.actions.confirmCancel')}
                    </Button>
                  </div>
                </div>
              ) : (
                <Button type="button" variant="outline" size="sm" onClick={() => setShowAddLineItem(true)}>
                  <PlusCircle className="h-4 w-4" />
                  {t('customs_documents.detail.actions.addLineItem')}
                </Button>
              )}
            </CardContent>
          </Card>
        </div>
      </PageBody>
    </Page>
  )
}

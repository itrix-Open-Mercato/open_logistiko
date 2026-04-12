export type CustomsBatchDocumentKind = 'bill_of_lading' | 'commercial_invoice' | 'packing_list'

export type CustomsBatchDocumentLike = {
  name: string
}

export type CustomsBatchDocumentGroup<TDocument extends CustomsBatchDocumentLike> = {
  batchKey: string
  documents: Partial<Record<CustomsBatchDocumentKind, TDocument>>
  /** Files that did not match any known document kind — attached as `kind: 'other'` */
  otherFiles: TDocument[]
  fileCount: number
  isComplete: boolean
}

export const CUSTOMS_BATCH_DOCUMENT_KINDS: CustomsBatchDocumentKind[] = [
  'bill_of_lading',
  'commercial_invoice',
  'packing_list',
]

const DOCUMENT_KIND_PATTERNS: Array<{ kind: CustomsBatchDocumentKind; patterns: RegExp[] }> = [
  {
    kind: 'bill_of_lading',
    patterns: [
      /\bbill[\s_-]*of[\s_-]*lading\b/i,
      /\blading\b/i,
      /\bbol\b/i,
      /\bbl[\s_-]*\d/i,
    ],
  },
  {
    kind: 'commercial_invoice',
    patterns: [
      /\bcommercial[\s_-]*invoice\b/i,
      /\binvoice\b/i,
      /\bfaktura\b/i,
      /\bci[\s_-]*\d/i,
    ],
  },
  {
    kind: 'packing_list',
    patterns: [
      /\bpacking[\s_-]*list\b/i,
      /\bpack[\s_-]*list\b/i,
      /\bpacking\b/i,
      /\bpl[\s_-]*\d/i,
    ],
  },
]

const BATCH_KEY_PATTERNS: RegExp[] = [
  /(?:^|[\s_-])(?:set|zestaw|batch|partia)[\s_-]*(\d+)(?:$|[\s_-])/i,
  /(?:^|[\s_-])(\d+)(?:$|[\s_-])/,
]

function normalizeFileName(fileName: string): string {
  return fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function classifyCustomsDocumentFileName(fileName: string): CustomsBatchDocumentKind | null {
  const normalized = normalizeFileName(fileName)

  for (const candidate of DOCUMENT_KIND_PATTERNS) {
    if (candidate.patterns.some((pattern) => pattern.test(normalized))) {
      return candidate.kind
    }
  }

  return null
}


export function resolveCustomsDocumentBatchKey(fileName: string): string {
  const normalized = normalizeFileName(fileName)
  for (const pattern of BATCH_KEY_PATTERNS) {
    const match = pattern.exec(normalized)
    const key = match?.[1]
    if (key) return `set_${key.padStart(2, '0')}`
  }
  return 'set_ungrouped'
}

/**
 * Content hints passed alongside each file for content-based grouping.
 * `kind` is the detected document type from OCR. `linkingKeys` are shipment
 * identifiers extracted from the OCR text (container numbers, B/L numbers, etc.).
 */
export type CustomsBatchDocumentHint = {
  kind: CustomsBatchDocumentKind | null
  linkingKeys: string[]
}

const KEYLESS_BATCH = 'content_00'

function emptyGroup<TDocument extends CustomsBatchDocumentLike>(batchKey: string): CustomsBatchDocumentGroup<TDocument> {
  return { batchKey, documents: {}, otherFiles: [], fileCount: 0, isComplete: false }
}

function buildContentGroups<TDocument extends CustomsBatchDocumentLike>(
  files: TDocument[],
  hints: Map<string, CustomsBatchDocumentHint>,
): CustomsBatchDocumentGroup<TDocument>[] | null {
  // Index: linkingKey → batchKey for files that have at least one linking key
  const keyToBatch = new Map<string, string>()
  let batchCounter = 0

  const fileToGroup: Array<{ file: TDocument; kind: CustomsBatchDocumentKind | null; batchKey: string }> = []

  for (const file of files) {
    const hint = hints.get(file.name)
    // Files with no hint at all fall through to filename-based grouping below;
    // files with a null kind (unrecognised) are still associated with this batch as 'other'.
    if (!hint) continue

    if (!hint.linkingKeys.length) {
      fileToGroup.push({ file, kind: hint.kind, batchKey: KEYLESS_BATCH })
      continue
    }

    let assignedBatch: string | null = null
    for (const key of hint.linkingKeys) {
      const existing = keyToBatch.get(key)
      if (existing) {
        assignedBatch = existing
        break
      }
    }

    if (!assignedBatch) {
      assignedBatch = `content_${String(++batchCounter).padStart(2, '0')}`
    }

    for (const key of hint.linkingKeys) {
      keyToBatch.set(key, assignedBatch)
    }

    fileToGroup.push({ file, kind: hint.kind, batchKey: assignedBatch })
  }

  if (!fileToGroup.length) return null

  const groups = new Map<string, CustomsBatchDocumentGroup<TDocument>>()
  for (const { file, kind, batchKey } of fileToGroup) {
    const group = groups.get(batchKey) ?? emptyGroup<TDocument>(batchKey)
    if (kind && !group.documents[kind]) {
      group.documents[kind] = file
      group.fileCount += 1
    } else if (!kind) {
      group.otherFiles.push(file)
      group.fileCount += 1
    }
    groups.set(batchKey, group)
  }

  // If a keyless group exists alongside keyed groups, try to absorb its standard
  // documents into keyed groups that still have room, and merge other files too.
  const keylessGroup = groups.get(KEYLESS_BATCH)
  if (keylessGroup && groups.size > 1) {
    for (const [batchKey, group] of groups) {
      if (batchKey === KEYLESS_BATCH) continue
      for (const kind of CUSTOMS_BATCH_DOCUMENT_KINDS) {
        if (!group.documents[kind] && keylessGroup.documents[kind]) {
          group.documents[kind] = keylessGroup.documents[kind]!
          group.fileCount += 1
          delete keylessGroup.documents[kind]
          keylessGroup.fileCount -= 1
        }
      }
      if (keylessGroup.otherFiles.length) {
        group.otherFiles.push(...keylessGroup.otherFiles)
        group.fileCount += keylessGroup.otherFiles.length
        keylessGroup.otherFiles = []
        keylessGroup.fileCount = 0
      }
    }
    if (!keylessGroup.fileCount) groups.delete(KEYLESS_BATCH)
  }

  for (const group of groups.values()) {
    group.isComplete = CUSTOMS_BATCH_DOCUMENT_KINDS.every((k) => Boolean(group.documents[k]))
  }

  return Array.from(groups.values()).sort((a, b) => a.batchKey.localeCompare(b.batchKey))
}

/**
 * Groups customs document files into shipment sets.
 *
 * Strategy:
 * 1. Content-based: when `contentHints` are provided (from OCR), group by shared linking
 *    identifiers (container numbers, B/L numbers). Falls back to treating all detected
 *    documents as one group if no linking keys are found across files.
 * 2. Filename-based: when no content hints are provided, use filename patterns and
 *    set-number suffixes (Set_1, Set_2, …).
 */
export function groupCustomsDocumentFiles<TDocument extends CustomsBatchDocumentLike>(
  files: TDocument[],
  contentHints?: Map<string, CustomsBatchDocumentHint>,
): CustomsBatchDocumentGroup<TDocument>[] {
  if (contentHints?.size) {
    const contentGroups = buildContentGroups(files, contentHints)

    if (contentGroups?.length) {
      // If linking keys produced multiple groups, trust them.
      // If they all collapsed into one group (no cross-references found),
      // check whether there is more than one detected kind — if so, the single group is correct.
      return contentGroups
    }

    // Content hints present but no linking keys linked any docs: fall through to filename-based.
    // This handles the case where documents have no shared identifiers (e.g., single upload).
    const singleGroup = buildSingleGroupFromHints(files, contentHints)
    if (singleGroup) return [singleGroup]
  }

  return groupByFileName(files)
}

function buildSingleGroupFromHints<TDocument extends CustomsBatchDocumentLike>(
  files: TDocument[],
  hints: Map<string, CustomsBatchDocumentHint>,
): CustomsBatchDocumentGroup<TDocument> | null {
  const group = emptyGroup<TDocument>('content_01')
  for (const file of files) {
    const hint = hints.get(file.name)
    if (!hint) continue
    if (hint.kind && !group.documents[hint.kind]) {
      group.documents[hint.kind] = file
      group.fileCount += 1
    } else if (!hint.kind) {
      group.otherFiles.push(file)
      group.fileCount += 1
    }
  }
  if (!group.fileCount) return null
  group.isComplete = CUSTOMS_BATCH_DOCUMENT_KINDS.every((k) => Boolean(group.documents[k]))
  return group
}

function groupByFileName<TDocument extends CustomsBatchDocumentLike>(
  files: TDocument[],
): CustomsBatchDocumentGroup<TDocument>[] {
  const groups = new Map<string, CustomsBatchDocumentGroup<TDocument>>()

  for (const file of files) {
    const kind = classifyCustomsDocumentFileName(file.name)
    const batchKey = resolveCustomsDocumentBatchKey(file.name)
    const group = groups.get(batchKey) ?? emptyGroup<TDocument>(batchKey)
    if (kind && !group.documents[kind]) {
      group.documents[kind] = file
      group.fileCount += 1
      group.isComplete = CUSTOMS_BATCH_DOCUMENT_KINDS.every((documentKind) => Boolean(group.documents[documentKind]))
    } else if (!kind) {
      group.otherFiles.push(file)
      group.fileCount += 1
    }
    groups.set(batchKey, group)
  }

  // When there is exactly one real group alongside ungrouped extras, absorb the extras.
  // This handles folders where the core documents have set numbers but the extra file doesn't.
  const ungrouped = groups.get('set_ungrouped')
  if (ungrouped) {
    const realGroups = Array.from(groups.values()).filter((g) => g.batchKey !== 'set_ungrouped')
    if (realGroups.length === 1) {
      const main = realGroups[0]
      for (const kind of CUSTOMS_BATCH_DOCUMENT_KINDS) {
        if (!main.documents[kind] && ungrouped.documents[kind]) {
          main.documents[kind] = ungrouped.documents[kind]!
          main.fileCount += 1
          main.isComplete = CUSTOMS_BATCH_DOCUMENT_KINDS.every((k) => Boolean(main.documents[k]))
        }
      }
      main.otherFiles.push(...ungrouped.otherFiles)
      main.fileCount += ungrouped.otherFiles.length
      groups.delete('set_ungrouped')
    }
  }

  return Array.from(groups.values()).sort((left, right) => left.batchKey.localeCompare(right.batchKey))
}

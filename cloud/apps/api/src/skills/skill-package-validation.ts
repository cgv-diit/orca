import { createHash } from 'node:crypto'
import type { Readable } from 'node:stream'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'

const TAR_BLOCK_BYTES = 512
const MAX_MANIFEST_BYTES = 1024 * 1024
const MAX_EXPANDED_BYTES = 40 * 1024 * 1024
const MAX_FILES = 512
const MAX_FILE_BYTES = 4 * 1024 * 1024
const MAX_TOTAL_FILE_BYTES = 32 * 1024 * 1024
const SHA256_PATTERN = /^[a-f0-9]{64}$/
const SKILL_PACKAGE_ERROR_PATTERN = /^skill_[a-z0-9_]{1,120}$/
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
const PLUGIN_NAME_PATTERN = /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/
const AGENT_PLUGIN_SCHEMA_V1 = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
const ORCA_BUNDLE_MANIFEST_PATH = 'dev.orca.skill-sharing/manifest.json'
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const WINDOWS_RESERVED_SEGMENT = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const FILE_KEYS = new Set([
  'path',
  'size',
  'executable',
  'classification',
  'sha256',
  'identitySha256'
])
const MANIFEST_KEYS = new Set([
  'schemaVersion',
  'packageId',
  'versionId',
  'name',
  'description',
  'createdAt',
  'files',
  'packageDigest'
])
const BUNDLE_MANIFEST_KEYS = new Set([
  'schemaVersion',
  'packageId',
  'versionId',
  'bundleName',
  'description',
  'createdAt',
  'skills',
  'bundleDigest'
])
const BUNDLE_SKILL_KEYS = new Set(['id', 'name', 'description', 'digest', 'files'])

function validSkillName(name: string): boolean {
  return NAME_PATTERN.test(name) && !WINDOWS_RESERVED_SEGMENT.test(name)
}

export type CloudSkillPackageFile = {
  path: string
  size: number
  executable: boolean
  classification: 'text' | 'binary'
  sha256: string
  identitySha256: string
}

export type CloudSkillPackageManifest = {
  schemaVersion: 1
  packageId: string
  versionId: string
  name: string
  description: string
  createdAt: string
  files: CloudSkillPackageFile[]
  packageDigest: string
}

export type CloudSkillBundleEntry = {
  id: string
  name: string
  description: string
  digest: string
  files: CloudSkillPackageFile[]
}

export type CloudSkillBundleManifest = {
  schemaVersion: 1
  packageId: string
  versionId: string
  bundleName: string
  description: string
  createdAt: string
  skills: CloudSkillBundleEntry[]
  bundleDigest: string
}

export type CloudSkillManifest = CloudSkillPackageManifest | CloudSkillBundleManifest

export function cloudSkillManifestName(manifest: CloudSkillManifest): string {
  return 'bundleName' in manifest ? manifest.bundleName : manifest.name
}

export function cloudSkillManifestDigest(manifest: CloudSkillManifest): string {
  return 'bundleDigest' in manifest ? manifest.bundleDigest : manifest.packageDigest
}

class BoundedStreamReader {
  private readonly iterator: AsyncIterator<Buffer>
  private current: Buffer<ArrayBufferLike> = Buffer.alloc(0)
  private offset = 0
  private consumed = 0

  constructor(stream: Readable) {
    this.iterator = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>
  }

  async read(length: number): Promise<Buffer> {
    const result = await this.readOrNull(length)
    if (!result) throw new Error('skill_package_tar_truncated')
    return result
  }

  async readOrNull(length: number): Promise<Buffer | null> {
    const result = Buffer.alloc(length)
    let written = 0
    while (written < length) {
      if (this.offset >= this.current.length) {
        const next = await this.iterator.next()
        if (next.done) {
          if (written === 0) return null
          throw new Error('skill_package_tar_truncated')
        }
        this.current = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value)
        this.offset = 0
      }
      const available = Math.min(length - written, this.current.length - this.offset)
      this.current.copy(result, written, this.offset, this.offset + available)
      this.offset += available
      written += available
      this.consumed += available
      if (this.consumed > MAX_EXPANDED_BYTES) {
        throw new Error('skill_package_expanded_size_limit')
      }
    }
    return result
  }
}

function readString(header: Buffer, offset: number, length: number): string {
  const nullIndex = header.indexOf(0, offset)
  const end = nullIndex === -1 || nullIndex > offset + length ? offset + length : nullIndex
  return header.subarray(offset, end).toString('utf8')
}

function readOctal(header: Buffer, offset: number, length: number): number {
  const value = readString(header, offset, length).trim()
  if (!/^[0-7]+$/.test(value)) throw new Error('skill_package_tar_number_invalid')
  const parsed = Number.parseInt(value, 8)
  if (!Number.isSafeInteger(parsed)) throw new Error('skill_package_tar_number_invalid')
  return parsed
}

export function parseCloudSkillTarHeader(
  header: Buffer
): { path: string; size: number; executable: boolean } | null {
  if (header.length !== TAR_BLOCK_BYTES) throw new Error('skill_package_tar_truncated')
  if (header.every((byte) => byte === 0)) return null
  const expectedChecksum = readOctal(header, 148, 8)
  const checksumHeader = Buffer.from(header)
  checksumHeader.fill(0x20, 148, 156)
  if (checksumHeader.reduce((sum, byte) => sum + byte, 0) !== expectedChecksum) {
    throw new Error('skill_package_tar_checksum_invalid')
  }
  if (readString(header, 257, 6) !== 'ustar' || readString(header, 263, 2) !== '00') {
    throw new Error('skill_package_tar_format_invalid')
  }
  if (header[156] !== 0 && header[156] !== '0'.charCodeAt(0)) {
    throw new Error('skill_package_tar_entry_type')
  }
  const name = readString(header, 0, 100)
  const prefix = readString(header, 345, 155)
  const path = prefix ? `${prefix}/${name}` : name
  if (!path) throw new Error('skill_package_tar_path_invalid')
  return {
    path,
    size: readOctal(header, 124, 12),
    executable: (readOctal(header, 100, 8) & 0o111) !== 0
  }
}

function validatePath(path: string): void {
  if (
    path !== path.normalize('NFC') ||
    Buffer.byteLength(path, 'utf8') > 1024 ||
    path.startsWith('/') ||
    path.includes('\\') ||
    path.includes('\0')
  ) {
    throw new Error('skill_package_path_invalid')
  }
  const segments = path.split('/')
  if (segments.length > 16) throw new Error('skill_package_path_invalid')
  for (const segment of segments) {
    if (
      !segment ||
      segment === '.' ||
      segment === '..' ||
      Buffer.byteLength(segment, 'utf8') > 255 ||
      /[\u0000-\u001f:*?"<>|]/.test(segment) ||
      /[ .]$/.test(segment) ||
      WINDOWS_RESERVED_SEGMENT.test(segment)
    ) {
      throw new Error('skill_package_path_invalid')
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(value)
  return keys.length === allowed.size && keys.every((key) => allowed.has(key))
}

function parseFile(value: unknown): CloudSkillPackageFile {
  if (!isRecord(value) || !hasOnlyKeys(value, FILE_KEYS)) {
    throw new Error('skill_package_manifest_invalid')
  }
  const file = value as Partial<CloudSkillPackageFile>
  if (
    typeof file.path !== 'string' ||
    typeof file.size !== 'number' ||
    !Number.isInteger(file.size) ||
    file.size < 0 ||
    file.size > MAX_FILE_BYTES ||
    typeof file.executable !== 'boolean' ||
    (file.classification !== 'text' && file.classification !== 'binary') ||
    typeof file.sha256 !== 'string' ||
    !SHA256_PATTERN.test(file.sha256) ||
    typeof file.identitySha256 !== 'string' ||
    !SHA256_PATTERN.test(file.identitySha256)
  ) {
    throw new Error('skill_package_manifest_invalid')
  }
  validatePath(file.path)
  return file as CloudSkillPackageFile
}

function packageDigest(files: readonly CloudSkillPackageFile[]): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        files.map((file) => ({
          path: file.path,
          executable: file.executable,
          classification: file.classification,
          identitySha256: file.identitySha256
        }))
      )
    )
    .digest('hex')
}

export function parseCloudSkillPackageManifest(value: unknown): CloudSkillPackageManifest {
  if (!isRecord(value) || !hasOnlyKeys(value, MANIFEST_KEYS)) {
    throw new Error('skill_package_manifest_invalid')
  }
  const manifest = value as Partial<CloudSkillPackageManifest>
  if (
    manifest.schemaVersion !== 1 ||
    typeof manifest.packageId !== 'string' ||
    !ID_PATTERN.test(manifest.packageId) ||
    typeof manifest.versionId !== 'string' ||
    !ID_PATTERN.test(manifest.versionId) ||
    typeof manifest.name !== 'string' ||
    !validSkillName(manifest.name) ||
    typeof manifest.description !== 'string' ||
    manifest.description.length > 4096 ||
    typeof manifest.createdAt !== 'string' ||
    !ISO_DATETIME_PATTERN.test(manifest.createdAt) ||
    !Number.isFinite(Date.parse(manifest.createdAt)) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length < 1 ||
    manifest.files.length > MAX_FILES ||
    typeof manifest.packageDigest !== 'string' ||
    !SHA256_PATTERN.test(manifest.packageDigest)
  ) {
    throw new Error('skill_package_manifest_invalid')
  }
  const files = manifest.files.map(parseFile)
  let previous: string | null = null
  let totalBytes = 0
  const folded = new Set<string>()
  for (const file of files) {
    if (previous !== null && file.path <= previous) {
      throw new Error('skill_package_manifest_path_order')
    }
    previous = file.path
    const foldedPath = file.path.toLocaleLowerCase('en-US')
    if (folded.has(foldedPath)) throw new Error('skill_package_case_collision')
    folded.add(foldedPath)
    totalBytes += file.size
    if (totalBytes > MAX_TOTAL_FILE_BYTES) throw new Error('skill_package_total_size_limit')
  }
  if (!files.some((file) => file.path === 'SKILL.md')) {
    throw new Error('skill_package_skill_markdown_required')
  }
  if (packageDigest(files) !== manifest.packageDigest) {
    throw new Error('skill_package_digest_mismatch')
  }
  return { ...(manifest as CloudSkillPackageManifest), files }
}

function parseBundleSkill(value: unknown): CloudSkillBundleEntry {
  if (!isRecord(value) || !hasOnlyKeys(value, BUNDLE_SKILL_KEYS)) {
    throw new Error('skill_package_manifest_invalid')
  }
  const skill = value as Partial<CloudSkillBundleEntry>
  if (
    typeof skill.id !== 'string' ||
    !ID_PATTERN.test(skill.id) ||
    typeof skill.name !== 'string' ||
    !validSkillName(skill.name) ||
    typeof skill.description !== 'string' ||
    skill.description.length > 4096 ||
    typeof skill.digest !== 'string' ||
    !SHA256_PATTERN.test(skill.digest) ||
    !Array.isArray(skill.files) ||
    skill.files.length < 1 ||
    skill.files.length > MAX_FILES
  ) {
    throw new Error('skill_package_manifest_invalid')
  }
  const files = skill.files.map(parseFile)
  let previousPath: string | null = null
  const foldedPaths = new Set<string>()
  for (const file of files) {
    if (previousPath !== null && file.path <= previousPath) {
      throw new Error('skill_package_manifest_path_order')
    }
    previousPath = file.path
    const foldedPath = file.path.toLocaleLowerCase('en-US')
    if (foldedPaths.has(foldedPath)) throw new Error('skill_package_case_collision')
    foldedPaths.add(foldedPath)
  }
  if (!files.some((file) => file.path === 'SKILL.md')) {
    throw new Error('skill_package_skill_markdown_required')
  }
  if (packageDigest(files) !== skill.digest) {
    throw new Error('skill_package_digest_mismatch')
  }
  return { ...(skill as CloudSkillBundleEntry), files }
}

function bundleDigest(skills: readonly CloudSkillBundleEntry[]): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        skills.map((skill) => ({ id: skill.id, name: skill.name, digest: skill.digest }))
      )
    )
    .digest('hex')
}

export function parseCloudSkillBundleManifest(value: unknown): CloudSkillBundleManifest {
  if (!isRecord(value) || !hasOnlyKeys(value, BUNDLE_MANIFEST_KEYS)) {
    throw new Error('skill_package_manifest_invalid')
  }
  const manifest = value as Partial<CloudSkillBundleManifest>
  if (
    manifest.schemaVersion !== 1 ||
    typeof manifest.packageId !== 'string' ||
    !ID_PATTERN.test(manifest.packageId) ||
    typeof manifest.versionId !== 'string' ||
    !ID_PATTERN.test(manifest.versionId) ||
    typeof manifest.bundleName !== 'string' ||
    !PLUGIN_NAME_PATTERN.test(manifest.bundleName) ||
    typeof manifest.description !== 'string' ||
    manifest.description.length > 4096 ||
    typeof manifest.createdAt !== 'string' ||
    !ISO_DATETIME_PATTERN.test(manifest.createdAt) ||
    !Number.isFinite(Date.parse(manifest.createdAt)) ||
    !Array.isArray(manifest.skills) ||
    manifest.skills.length < 1 ||
    manifest.skills.length > MAX_FILES ||
    typeof manifest.bundleDigest !== 'string' ||
    !SHA256_PATTERN.test(manifest.bundleDigest)
  ) {
    throw new Error('skill_package_manifest_invalid')
  }
  const skills = manifest.skills.map(parseBundleSkill)
  const ids = new Set<string>()
  const foldedNames = new Set<string>()
  let previousName: string | null = null
  let fileCount = 0
  let totalBytes = 0
  for (const skill of skills) {
    if (previousName !== null && skill.name <= previousName) {
      throw new Error('skill_bundle_skill_order')
    }
    previousName = skill.name
    const foldedName = skill.name.toLocaleLowerCase('en-US')
    if (ids.has(skill.id) || foldedNames.has(foldedName)) {
      throw new Error('skill_bundle_skill_collision')
    }
    ids.add(skill.id)
    foldedNames.add(foldedName)
    fileCount += skill.files.length
    totalBytes += skill.files.reduce((sum, file) => sum + file.size, 0)
    if (fileCount > MAX_FILES || totalBytes > MAX_TOTAL_FILE_BYTES) {
      throw new Error('skill_package_total_size_limit')
    }
  }
  if (bundleDigest(skills) !== manifest.bundleDigest) {
    throw new Error('skill_package_digest_mismatch')
  }
  return { ...(manifest as CloudSkillBundleManifest), skills }
}

function normalizedText(bytes: Buffer): Buffer | null {
  if (bytes.includes(0)) return null
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return Buffer.from(text.replace(/\r\n/g, '\n').replace(/\r/g, '\n'), 'utf8')
  } catch {
    return null
  }
}

async function consumePadding(reader: BoundedStreamReader, size: number): Promise<void> {
  const padding = (TAR_BLOCK_BYTES - (size % TAR_BLOCK_BYTES)) % TAR_BLOCK_BYTES
  if (padding > 0 && !(await reader.read(padding)).every((byte) => byte === 0)) {
    throw new Error('skill_package_tar_padding_invalid')
  }
}

async function readManifest(
  reader: BoundedStreamReader,
  header: { path: string; size: number; executable: boolean }
): Promise<CloudSkillPackageManifest> {
  if (!header || header.path !== 'manifest.json' || header.executable || header.size > MAX_MANIFEST_BYTES) {
    throw new Error('skill_package_manifest_envelope_invalid')
  }
  const bytes = await reader.read(header.size)
  await consumePadding(reader, header.size)
  try {
    return parseCloudSkillPackageManifest(JSON.parse(bytes.toString('utf8')))
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('skill_package_manifest_invalid')
    throw error
  }
}

function parsePluginManifest(value: unknown): { name: string; version?: string } {
  if (!isRecord(value)) throw new Error('skill_package_plugin_manifest_invalid')
  if (
    value.$schema !== AGENT_PLUGIN_SCHEMA_V1 ||
    typeof value.name !== 'string' ||
    !PLUGIN_NAME_PATTERN.test(value.name) ||
    (value.version !== undefined && typeof value.version !== 'string') ||
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.author !== undefined && !isRecord(value.author)) ||
    (value.keywords !== undefined &&
      (!Array.isArray(value.keywords) || value.keywords.some((item) => typeof item !== 'string')))
  ) {
    throw new Error('skill_package_plugin_manifest_invalid')
  }
  return { name: value.name, ...(typeof value.version === 'string' ? { version: value.version } : {}) }
}

async function readJsonEntry(
  reader: BoundedStreamReader,
  header: { path: string; size: number; executable: boolean },
  expectedPath: string
): Promise<unknown> {
  if (header.path !== expectedPath || header.executable || header.size > MAX_MANIFEST_BYTES) {
    throw new Error('skill_package_manifest_envelope_invalid')
  }
  const bytes = await reader.read(header.size)
  await consumePadding(reader, header.size)
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new Error('skill_package_manifest_invalid')
  }
}

function verifyFileIdentity(file: CloudSkillPackageFile, bytes: Buffer): void {
  const exactSha256 = createHash('sha256').update(bytes).digest('hex')
  const normalized = normalizedText(bytes)
  const classification = normalized ? 'text' : 'binary'
  const identitySha256 =
    normalized && !file.executable
      ? createHash('sha256').update(normalized).digest('hex')
      : exactSha256
  if (
    exactSha256 !== file.sha256 ||
    classification !== file.classification ||
    identitySha256 !== file.identitySha256
  ) {
    throw new Error('skill_package_file_identity_mismatch')
  }
}

async function requireArchiveEnd(reader: BoundedStreamReader): Promise<void> {
  for (let index = 0; index < 2; index += 1) {
    const block = await reader.read(TAR_BLOCK_BYTES)
    if (!block.every((byte) => byte === 0)) throw new Error('skill_package_tar_trailing_entry')
  }
  for (;;) {
    const block = await reader.readOrNull(TAR_BLOCK_BYTES)
    if (!block) return
    if (!block.every((byte) => byte === 0)) throw new Error('skill_package_tar_trailing_data')
  }
}

async function validateBundleEntries(
  reader: BoundedStreamReader,
  firstHeader: { path: string; size: number; executable: boolean }
): Promise<{ manifest: CloudSkillBundleManifest; extractedBytes: number }> {
  const plugin = parsePluginManifest(await readJsonEntry(reader, firstHeader, 'plugin.json'))
  const manifestHeader = parseCloudSkillTarHeader(await reader.read(TAR_BLOCK_BYTES))
  if (!manifestHeader) throw new Error('skill_package_manifest_envelope_invalid')
  const manifest = parseCloudSkillBundleManifest(
    await readJsonEntry(reader, manifestHeader, ORCA_BUNDLE_MANIFEST_PATH)
  )
  if (plugin.name !== manifest.bundleName || plugin.version !== manifest.versionId) {
    throw new Error('skill_package_manifest_identity_mismatch')
  }
  let extractedBytes = 0
  for (const skill of manifest.skills) {
    for (const file of skill.files) {
      const header = parseCloudSkillTarHeader(await reader.read(TAR_BLOCK_BYTES))
      if (
        !header ||
        header.path !== `skills/${skill.name}/${file.path}` ||
        header.size !== file.size ||
        header.executable !== file.executable
      ) {
        throw new Error('skill_package_file_envelope_mismatch')
      }
      const bytes = await reader.read(header.size)
      verifyFileIdentity(file, bytes)
      if (file.path === 'SKILL.md') {
        const name = /^---\s*\n[\s\S]*?^name:\s*['"]?([^'"\n]+)['"]?\s*$/m.exec(
          bytes.toString('utf8')
        )?.[1]
        if (name?.trim() !== skill.name) throw new Error('skill_package_skill_name_mismatch')
      }
      extractedBytes += bytes.length
      await consumePadding(reader, header.size)
    }
  }
  return { manifest, extractedBytes }
}

export async function validateCloudSkillPackage(input: {
  source: Readable
  maximumCompressedBytes: number
  signal?: AbortSignal
}): Promise<{
  manifest: CloudSkillManifest
  archiveSha256: string
  compressedBytes: number
  extractedBytes: number
}> {
  const archiveHash = createHash('sha256')
  let compressedBytes = 0
  const verifier = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      compressedBytes += chunk.length
      if (compressedBytes > input.maximumCompressedBytes) {
        callback(new Error('skill_package_compressed_size_limit'))
        return
      }
      archiveHash.update(chunk)
      callback(null, chunk)
    }
  })
  const gunzip = createGunzip()
  const completion = pipeline(input.source, verifier, gunzip, { signal: input.signal })
  const reader = new BoundedStreamReader(gunzip)
  try {
    const firstHeader = parseCloudSkillTarHeader(await reader.read(TAR_BLOCK_BYTES))
    if (!firstHeader) throw new Error('skill_package_manifest_envelope_invalid')
    let manifest: CloudSkillManifest
    let extractedBytes = 0
    if (firstHeader.path === 'plugin.json') {
      const validated = await validateBundleEntries(reader, firstHeader)
      manifest = validated.manifest
      extractedBytes = validated.extractedBytes
    } else {
      const legacy = await readManifest(reader, firstHeader)
      manifest = legacy
      for (const file of legacy.files) {
        const header = parseCloudSkillTarHeader(await reader.read(TAR_BLOCK_BYTES))
        if (
          !header ||
          header.path !== `skill/${file.path}` ||
          header.size !== file.size ||
          header.executable !== file.executable
        ) {
          throw new Error('skill_package_file_envelope_mismatch')
        }
        const bytes = await reader.read(header.size)
        verifyFileIdentity(file, bytes)
        if (file.path === 'SKILL.md') {
          const name = /^---\s*\n[\s\S]*?^name:\s*['"]?([^'"\n]+)['"]?\s*$/m.exec(
            bytes.toString('utf8')
          )?.[1]
          if (name?.trim() !== legacy.name) throw new Error('skill_package_skill_name_mismatch')
        }
        extractedBytes += bytes.length
        await consumePadding(reader, header.size)
      }
    }
    await requireArchiveEnd(reader)
    await completion
    return {
      manifest,
      archiveSha256: archiveHash.digest('hex'),
      compressedBytes,
      extractedBytes
    }
  } catch (error) {
    const abortReason = input.signal?.aborted ? input.signal.reason : undefined
    const failure =
      abortReason instanceof Error && SKILL_PACKAGE_ERROR_PATTERN.test(abortReason.message)
        ? abortReason
        : error instanceof Error && SKILL_PACKAGE_ERROR_PATTERN.test(error.message)
        ? error
        : new Error('skill_package_archive_invalid')
    input.source.destroy(failure)
    verifier.destroy(failure)
    gunzip.destroy(failure)
    await completion.catch(() => undefined)
    throw failure
  }
}

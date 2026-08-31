import type { FastifyReply, FastifyRequest } from 'fastify'
import { SkillPackageApiError } from '../skills/skill-package-service.js'

const ERROR_CATEGORY = /^[a-z0-9_]{1,128}$/

const DOMAIN_ERROR_STATUS = new Map<string, number>([
  ['skill_bundle_skill_collision', 400],
  ['skill_bundle_skill_order', 400],
  ['skill_idempotency_key_reused', 400],
  ['skill_package_case_collision', 400],
  ['skill_package_archive_invalid', 400],
  ['skill_package_compressed_size_limit', 400],
  ['skill_package_count_quota_exceeded', 400],
  ['skill_package_digest_mismatch', 400],
  ['skill_package_expanded_size_limit', 400],
  ['skill_package_file_envelope_mismatch', 400],
  ['skill_package_file_identity_mismatch', 400],
  ['skill_package_manifest_envelope_invalid', 400],
  ['skill_package_manifest_identity_mismatch', 400],
  ['skill_package_manifest_invalid', 400],
  ['skill_package_manifest_path_order', 400],
  ['skill_package_not_found', 404],
  ['skill_package_not_owned', 400],
  ['skill_package_organization_required', 400],
  ['skill_package_path_invalid', 400],
  ['skill_package_plugin_manifest_invalid', 400],
  ['skill_package_skill_markdown_required', 400],
  ['skill_package_skill_name_mismatch', 400],
  ['skill_package_storage_quota_exceeded', 400],
  ['skill_package_tar_checksum_invalid', 400],
  ['skill_package_tar_entry_type', 400],
  ['skill_package_tar_format_invalid', 400],
  ['skill_package_tar_number_invalid', 400],
  ['skill_package_tar_padding_invalid', 400],
  ['skill_package_tar_path_invalid', 400],
  ['skill_package_tar_trailing_data', 400],
  ['skill_package_tar_trailing_entry', 400],
  ['skill_package_tar_truncated', 400],
  ['skill_package_total_size_limit', 400],
  ['skill_package_version_has_active_share', 400],
  ['skill_package_version_not_found', 404],
  ['skill_share_count_quota_exceeded', 400],
  ['skill_share_revoked', 409],
  ['skill_upload_archive_identity_mismatch', 400],
  ['skill_upload_concurrency_quota_exceeded', 400],
  ['skill_upload_not_found', 404],
  ['skill_upload_not_pending', 400],
  ['skill_upload_object_mismatch', 400]
])

function categoryFromError(error: unknown): string {
  if (error instanceof SkillPackageApiError) return error.code
  return error instanceof Error &&
    ERROR_CATEGORY.test(error.message) &&
    DOMAIN_ERROR_STATUS.has(error.message)
    ? error.message
    : 'skill_package_request_failed'
}

export function sendSkillPackageRouteError(
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown
): FastifyReply {
  const errorCategory = categoryFromError(error)
  const statusCode =
    error instanceof SkillPackageApiError
      ? error.statusCode
      : (DOMAIN_ERROR_STATUS.get(errorCategory) ?? 500)
  request.server.log.warn({
    event: 'orca_skill_api_error',
    route: request.routeOptions.url,
    method: request.method,
    statusCode,
    errorCategory
  })
  if (statusCode === 503) reply.header('retry-after', '5')
  return reply.code(statusCode).send({
    code: errorCategory,
    message:
      error instanceof SkillPackageApiError ? error.message : 'The skill package request failed.'
  })
}

resource "google_service_account" "update_build" {
  project      = local.project
  account_id   = "crackedcode-update-build"
  display_name = "crackedcode update service builder"
}
resource "google_service_account" "update_runtime" {
  project      = local.project
  account_id   = "crackedcode-updates"
  display_name = "Read-only public update metadata service"
}
resource "google_artifact_registry_repository" "updates" {
  project       = local.project
  location      = "us-central1"
  repository_id = "crackedcode"
  format        = "DOCKER"
  depends_on    = [google_project_service.required]
}
resource "google_artifact_registry_repository_iam_member" "update_writer" {
  project    = local.project
  location   = google_artifact_registry_repository.updates.location
  repository = google_artifact_registry_repository.updates.name
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.update_build.email}"
}
resource "google_project_iam_member" "update_build_logs" {
  project = local.project
  role    = "roles/logging.logWriter"
  member  = "serviceAccount:${google_service_account.update_build.email}"
}
resource "google_storage_bucket_iam_member" "update_build_source" {
  bucket = google_storage_bucket.artifacts.name
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${google_service_account.update_build.email}"
}
resource "google_project_iam_member" "ci_update_roles" {
  for_each = toset(["roles/cloudbuild.builds.editor"])
  project  = local.project
  role     = each.value
  member   = local.ci
}
resource "google_service_account_iam_member" "ci_update_act_as" {
  for_each           = { build = google_service_account.update_build.name, runtime = google_service_account.update_runtime.name }
  service_account_id = each.value
  role               = "roles/iam.serviceAccountUser"
  member             = local.ci
}

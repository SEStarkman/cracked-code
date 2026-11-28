terraform {
  required_version = ">= 1.15.5, < 2.0.0"
  backend "gcs" {}
  required_providers { google = { source = "hashicorp/google", version = "= 7.45.0" } }
}
provider "google" {
  project = var.project_id
  region  = "us-central1"
}
provider "google-beta" {
  project = var.project_id
  region  = "us-central1"
}
locals {
  project = var.project_id
  ci      = "serviceAccount:${var.ci_service_account}"
}
resource "google_project_service" "required" {
  for_each           = toset(["serviceusage.googleapis.com", "cloudresourcemanager.googleapis.com", "firebase.googleapis.com", "firebasehosting.googleapis.com", "iam.googleapis.com", "storage.googleapis.com", "artifactregistry.googleapis.com", "cloudbuild.googleapis.com", "run.googleapis.com"])
  project            = local.project
  service            = each.value
  disable_on_destroy = false
}
resource "google_firebase_project" "app" {
  provider   = google-beta
  project    = local.project
  depends_on = [google_project_service.required]
}
resource "google_firebase_hosting_site" "app" {
  provider   = google-beta
  project    = local.project
  site_id    = local.project
  depends_on = [google_firebase_project.app]
  lifecycle { prevent_destroy = true }
}
resource "google_storage_bucket" "state" {
  project                     = local.project
  name                        = "${var.project_id}-terraform-state"
  location                    = "US-CENTRAL1"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false
  versioning { enabled = true }
  lifecycle { prevent_destroy = true }
}
resource "google_storage_bucket" "artifacts" {
  project                     = local.project
  name                        = "${var.project_id}-release-artifacts"
  location                    = "US-CENTRAL1"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false
  versioning { enabled = true }
  lifecycle { prevent_destroy = true }
  depends_on = [google_project_service.required]
}
resource "google_storage_bucket_iam_member" "state_objects" {
  bucket = google_storage_bucket.state.name
  role   = "roles/storage.objectAdmin"
  member = local.ci
}
resource "google_storage_bucket_iam_member" "state_metadata" {
  bucket = google_storage_bucket.state.name
  role   = "roles/storage.legacyBucketReader"
  member = local.ci
}
resource "google_storage_bucket_iam_member" "artifact_objects" {
  bucket = google_storage_bucket.artifacts.name
  role   = "roles/storage.objectAdmin"
  member = local.ci
}
resource "google_project_iam_member" "ci_hosting" {
  project = local.project
  role    = "roles/firebasehosting.admin"
  member  = local.ci
}
resource "google_project_iam_member" "ci_firebase_read" {
  project = local.project
  role    = "roles/firebase.viewer"
  member  = local.ci
}
resource "google_project_iam_member" "ci_api_consumer" {
  project = local.project
  role    = "roles/serviceusage.serviceUsageConsumer"
  member  = local.ci
}
output "hosting_url" { value = google_firebase_hosting_site.app.default_url }
output "hosting_site" { value = google_firebase_hosting_site.app.site_id }
output "artifact_bucket" { value = google_storage_bucket.artifacts.name }

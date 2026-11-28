terraform {
  required_version = ">= 1.15.5, < 2.0.0"
  backend "gcs" {}
  required_providers { google = { source = "hashicorp/google", version = "= 7.45.0" } }
}
provider "google" { project = var.project_id }
variable "image" {
  type = string
  validation {
    condition     = can(regex("^us-central1-docker.pkg.dev/${var.project_id}/crackedcode/updates@sha256:[a-f0-9]{64}$", var.image))
    error_message = "Use the exact tested update-service image digest."
  }
}
resource "google_cloud_run_v2_service" "updates" {
  name                = "crackedcode-updates"
  location            = "us-central1"
  deletion_protection = true
  ingress             = "INGRESS_TRAFFIC_ALL"
  template {
    service_account = "crackedcode-updates@${var.project_id}.iam.gserviceaccount.com"
    timeout         = "15s"
    containers {
      image = var.image
      ports { container_port = 8080 }
      resources {
        limits   = { cpu = "1", memory = "256Mi" }
        cpu_idle = true
      }
    }
  }
}
resource "google_cloud_run_v2_service_iam_member" "public_feed" {
  project  = var.project_id
  location = google_cloud_run_v2_service.updates.location
  name     = google_cloud_run_v2_service.updates.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}
output "update_url" { value = google_cloud_run_v2_service.updates.uri }

# Bootstrap is operator-owned. CI can update only this service after initial creation.
resource "google_cloud_run_v2_service_iam_member" "ci_deploy" {
  project  = var.project_id
  location = google_cloud_run_v2_service.updates.location
  name     = google_cloud_run_v2_service.updates.name
  role     = "roles/run.developer"
  member   = "serviceAccount:${var.ci_service_account}"
}

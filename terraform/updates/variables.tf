variable "project_id" {
  type        = string
  description = "Your dedicated app project ID."
}
variable "ci_service_account" {
  type        = string
  description = "Explicit CI principal email; never a JSON service-account key."
}

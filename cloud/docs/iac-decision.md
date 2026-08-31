# IaC Decision

Use Terraform for the initial Orca Cloud infrastructure, while keeping the configuration compatible with OpenTofu where practical.

## Why

- The team already has Terraform experience from Stably infrastructure.
- Google Cloud's documented IaC path is Terraform-first, including the Google provider and Infrastructure Manager.
- GCS remote state is simple and keeps state out of git.
- OpenTofu remains a credible escape hatch because the workflow and configuration shape are intentionally similar for this use case.

## Why Not Pulumi Now

Pulumi is attractive because the team writes TypeScript and it can model infrastructure in a normal programming language. The tradeoff is that it changes the review and operational workflow at the same time we are introducing GCP, Cloud Run, DNS, and a new private backend repo.

Revisit Pulumi if the infrastructure becomes highly dynamic or if TypeScript-native component abstractions would clearly reduce complexity.

## Why Not GCP Infrastructure Manager Now

Infrastructure Manager is worth considering later as a managed runner for Terraform. For the first pass, GitHub Actions plus GCS remote state is easier for the team to inspect, debug, and run locally.


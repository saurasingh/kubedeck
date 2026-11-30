# Adjust AWS Terraform Resources

This folder manages the AWS infrastructure for the Adjust project within the DWH panel. It provisions IAM resources, an S3 bucket, and supporting policies for secure storage and access. Below you'll find definitions for each resource and a lineage map showing their dependencies.

---

## Resources Overview

### 1. S3 Bucket and Related Resources (`s3.tf`)
- **aws_s3_bucket.adjust_s3**: Main S3 bucket named from `local.adjust_bucket_name` (`isc-adjust`).
- **aws_s3_bucket_acl.adjust_s3_acl**: Applies a `private` ACL to the bucket.
- **aws_s3_bucket_public_access_block.adjust_s3_block_public_access**: Blocks all forms of public access.
- **aws_s3_bucket_versioning.adjust_s3_versioning**: Enables versioning for objects.
- **aws_s3_bucket_server_side_encryption_configuration.adjust_s3_encryption**: Enables AES256 server-side encryption.

**Dependencies**: All these resources depend on the creation of `aws_s3_bucket.adjust_s3`.

---

### 2. IAM Resources (`iam.tf`)
- **aws_iam_user.adjust_s3_user**: IAM user for S3 access.
- **aws_iam_group.adjust_s3_group**: IAM group for organization.
- **aws_iam_user_group_membership.adjust_s3_group_membership**: User membership in the group.
- **aws_iam_policy.adjust_s3_group_policy**: Policy document generated from `data.aws_iam_policy_document.adjust_iam_policy`.
- **aws_iam_group_policy_attachment.adjust_s3_group_policy_attachment**: Attaches the policy to the group.
- **aws_iam_access_key.adjust_s3_user_access_key**: Access key for the user.
- **pgp_key.adjust_s3_login_key**: PGP key for secure login.
- **aws_ssm_parameter.adjust_s3_pgp_public_secret / adjust_s3_pgp_public_key**: Stores secrets in AWS SSM Parameter Store.

**Dependencies**:
- IAM policy document depends on the S3 bucket ARN.
- Group policy depends on the policy document.
- Access key depends on user creation.
- SSM Parameters depend on the access key.

---

### 3. IAM Policy Document (`data.tf`)
- **data.aws_iam_policy_document.adjust_iam_policy**: Defines permissions for the Adjust S3 bucket.
  - **Depends on**: The S3 bucket ARN.

---

### 4. IAM Roles for Snowflake Integration (`roles.tf`)
- **data.terraform_remote_state.snowflake_storage_integration**: Imports outputs from the Snowflake storage integration state.
- **data.aws_iam_policy_document.adjust_s3_role_policy_document**: Generates trust relationship for Snowflake integration.
- **aws_iam_role.adjust_s3_snowflake_role**: IAM role for Snowflake, using the policy document above.
- **aws_iam_role_policy.adjust_s3_snowflake_role_policy**: Role policy granting S3 access to Snowflake.

**Dependencies**:
- Role policy document depends on remote state outputs.
- IAM role depends on policy document.
- Role policy depends on IAM role.

---

### 5. Locals (`locals.tf`)
- **local.default_tags**: Standard tags applied across resources for environment, team, stewardship, etc.
- **local.adjust_bucket_name**: S3 bucket name.

---

### 6. Backend and Providers (`remote-backend.tf`)
- **module.sf_credentials**: Imports Snowflake credentials.
- **terraform backend "s3"**: Stores Terraform state in a separate S3 bucket with DynamoDB locking.
- **provider blocks**: AWS, Snowflake, and PGP providers are configured.

---

## Resource Lineage Diagram

Below is a textual lineage showing the resource relationships:

```
local.adjust_bucket_name ──┬─> aws_s3_bucket.adjust_s3 ──┬─> aws_s3_bucket_acl.adjust_s3_acl
                           │                              ├─> aws_s3_bucket_public_access_block.adjust_s3_block_public_access
                           │                              ├─> aws_s3_bucket_versioning.adjust_s3_versioning
                           │                              └─> aws_s3_bucket_server_side_encryption_configuration.adjust_s3_encryption
                           │
data.aws_iam_policy_document.adjust_iam_policy (uses aws_s3_bucket.adjust_s3.arn)
   │
aws_iam_policy.adjust_s3_group_policy (from data.aws_iam_policy_document.adjust_iam_policy)
   │
aws_iam_group_policy_attachment.adjust_s3_group_policy_attachment (attaches to group)
   │
aws_iam_user.adjust_s3_user ──┬─> aws_iam_user_group_membership.adjust_s3_group_membership (joins group)
                              └─> aws_iam_access_key.adjust_s3_user_access_key ──┬─> aws_ssm_parameter.adjust_s3_pgp_public_secret
                                                                                  └─> aws_ssm_parameter.adjust_s3_pgp_public_key

PGP key and SSM params used for secure login integration.

Snowflake integration:
data.terraform_remote_state.snowflake_storage_integration ──> data.aws_iam_policy_document.adjust_s3_role_policy_document
   │
aws_iam_role.adjust_s3_snowflake_role (assume_role_policy from above)
   │
aws_iam_role_policy.adjust_s3_snowflake_role_policy (applies S3 access permissions)
```

---

## Notes

- All resources are tagged with environment, ownership, and stewardship details.
- Sensitive outputs (like access key secrets) are stored in SSM Parameter Store.
- Snowflake integration uses remote state and trust relationships for secure cross-cloud access.

---

## File Inventory

- `data.tf` : IAM policy document for S3 permissions.
- `iam.tf` : IAM user, group, policies, access keys, and SSM parameters.
- `locals.tf` : Common variables and tags.
- `remote-backend.tf` : Backend state and provider configuration.
- `roles.tf` : Snowflake integration roles and policies.
- `s3.tf` : S3 bucket, ACLs, versioning, encryption.

---

## How to Extend

- Add new IAM users/groups or S3 buckets by copying the relevant resource blocks and updating the names/permissions.
- Update policies as requirements change for permissions or integrations.
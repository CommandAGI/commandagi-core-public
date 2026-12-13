// A seeded sample project so the canvas is beautiful on first open — a small but realistic web-app
// stack: an AWS VPC with public/private subnets, an ECS service behind an ALB, an RDS database, an S3
// bucket + CloudFront distribution, and a Cloudflare DNS record pointing at the CDN. It exercises the
// parser (cross-file references, multi-provider swimlanes, a dependency chain several columns deep).

import { type TfFile } from "./model";

export const SAMPLE_PROJECT: TfFile[] = [
  {
    path: "main.tf",
    text: `terraform {
  required_providers {
    aws        = { source = "hashicorp/aws", version = "~> 5.0" }
    cloudflare = { source = "cloudflare/cloudflare", version = "~> 4.0" }
  }
}

provider "aws" {
  region = "us-west-2"
}

provider "cloudflare" {}

variable "app_name" {
  type    = string
  default = "commandagi-demo"
}
`,
  },
  {
    path: "network.tf",
    text: `resource "aws_vpc" "main" {
  cidr_block           = "10.0.0.0/16"
  enable_dns_hostnames = true
  tags                 = { Name = "main" }
}

resource "aws_subnet" "public" {
  vpc_id                  = aws_vpc.main.id
  cidr_block              = "10.0.1.0/24"
  map_public_ip_on_launch = true
}

resource "aws_subnet" "private" {
  vpc_id     = aws_vpc.main.id
  cidr_block = "10.0.2.0/24"
}

resource "aws_internet_gateway" "gw" {
  vpc_id = aws_vpc.main.id
}
`,
  },
  {
    path: "compute.tf",
    text: `resource "aws_ecs_cluster" "app" {
  name = var.app_name
}

resource "aws_lb" "public" {
  name               = "app-alb"
  load_balancer_type = "application"
  subnets            = [aws_subnet.public.id]
}

resource "aws_ecs_service" "web" {
  name            = "web"
  cluster         = aws_ecs_cluster.app.id
  desired_count   = 2
  load_balancer   = aws_lb.public.id
  network_subnet  = aws_subnet.private.id
}
`,
  },
  {
    path: "data.tf",
    text: `resource "aws_db_instance" "postgres" {
  identifier     = "app-db"
  engine         = "postgres"
  instance_class = "db.t3.micro"
  db_subnet      = aws_subnet.private.id
}

resource "aws_s3_bucket" "assets" {
  bucket = "commandagi-demo-assets"
}

resource "aws_cloudfront_distribution" "cdn" {
  origin_bucket = aws_s3_bucket.assets.id
  enabled       = true
}
`,
  },
  {
    path: "dns.tf",
    text: `resource "cloudflare_record" "www" {
  zone_id = "demo-zone"
  name    = "www"
  type    = "CNAME"
  value   = aws_cloudfront_distribution.cdn.id
}
`,
  },
];

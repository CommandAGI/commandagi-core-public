# A robot's URDF, xacro or MJCF imported as a device definition (`RobotImporter`, docs/devices.md § a robot from its URDF
# or MJCF, in the cloud): scripts/workbench/cad/robot_job.py behind the job door, one robot a container.
# Reason for a container: MuJoCo, CoACD, manifold3d and fast-simplification are native code with no Worker build, a
# repository is up to 4 GiB on a filesystem, and one import holds a core for minutes.
# It runs a repository nobody reviewed (a xacro evaluates expressions), so it holds no credential.
# The build context is the repository's root (only what is copied goes in: Dockerfile.dockerignore).
FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
RUN echo 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/80-retries && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends libgomp1 libgl1 libglib2.0-0 ca-certificates && rm -rf /var/lib/apt/lists/*
COPY scripts/workbench/cad/requirements.txt /repo/scripts/workbench/cad/requirements.txt
RUN pip install --no-cache-dir -r /repo/scripts/workbench/cad/requirements.txt
COPY scripts/workbench/cad /repo/scripts/workbench/cad
COPY deployments/workloads/kernels/fea/jobs.py /app/jobs.py
ENV HOME=/tmp \
    JOB_COMMAND='["python3", "/repo/scripts/workbench/cad/robot_job.py"]' \
    SELFCHECK='["python3", "-c", "import mujoco, trimesh, scipy, fast_simplification, xacro, collada, coacd, manifold3d; print(\"{\\\"mujoco\\\": \\\"%s\\\"}\" % mujoco.__version__)"]'
EXPOSE 8080
CMD ["python3", "-I", "/app/jobs.py"]

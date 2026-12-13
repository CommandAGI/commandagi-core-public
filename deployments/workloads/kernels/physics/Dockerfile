# A MuJoCo job stepped in the cloud (`Physics`, docs/engineering.md § a design stepped by MuJoCo, in the cloud):
# scripts/hardware/physics_run.py with its whole-body controller (wbc.py), its walk (walk.py) and a factory station's
# machines (factory.py), behind the job door (scripts/hardware/physics_job.py), one job a container.
# Reason for a container: MuJoCo and ProxQP are native code with no WASM build the controller can call, and one job
# steps for seconds to minutes of one core (a 180 s task at 1 ms steps, the QP solved at each control tick).
# The pictures (--shots) are drawn by EGL on Mesa's software renderer: Cloudflare's containers have no GPU.
# It runs a caller's job, so it holds no credential and reaches no network: its one output is its answer.
# The build context is the repository's root (only what is copied goes in: Dockerfile.dockerignore).
#
# The G1's MJCF: MuJoCo Menagerie's unitree_g1 at f3b6013 (BSD-3-Clause, Google DeepMind; derived from Unitree's
# g1_29dof_rev_1_0 description), as working/home+user-commandagi+global/devices/unitree-g1-dex3/definition.tsx `conversion` names it, kept under
# /models at its CAD-cache path (menagerie-f3b6013/unitree_g1/).
FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64 AS models
RUN echo 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/80-retries && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
ARG MENAGERIE=f3b6013629c7b94f8ee93fd977b161fa8350f9bc
RUN git init -q /src && cd /src \
 && git remote add origin https://github.com/google-deepmind/mujoco_menagerie.git \
 && git sparse-checkout set --no-cone /unitree_g1/ \
 && git fetch -q --depth 1 --filter=blob:none origin "$MENAGERIE" \
 && git checkout -q FETCH_HEAD \
 && test -f unitree_g1/g1_with_hands.xml && test -f unitree_g1/LICENSE \
 && mkdir -p /models/menagerie-f3b6013 && cp -r unitree_g1 /models/menagerie-f3b6013/unitree_g1

FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
RUN echo 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/80-retries && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends libegl1 libegl-mesa0 libgl1-mesa-dri libgles2 libgl1 libglib2.0-0 libgomp1 && rm -rf /var/lib/apt/lists/*
COPY scripts/hardware/requirements.txt /repo/scripts/hardware/requirements.txt
RUN pip install --no-cache-dir -r /repo/scripts/hardware/requirements.txt
COPY --from=models /models /models
COPY scripts/hardware/physics_run.py scripts/hardware/wbc.py scripts/hardware/walk.py scripts/hardware/factory.py scripts/hardware/physics_job.py /repo/scripts/hardware/
COPY deployments/workloads/kernels/fea/jobs.py /app/jobs.py
ENV HOME=/tmp \
    MUJOCO_GL=egl \
    PHYSICS_MODELS=/models \
    JOB_COMMAND='["python3", "-I", "/repo/scripts/hardware/physics_job.py"]' \
    SELFCHECK='["python3", "-I", "/repo/scripts/hardware/physics_job.py", "--selfcheck"]'
EXPOSE 8080
CMD ["python3", "-I", "/app/jobs.py"]

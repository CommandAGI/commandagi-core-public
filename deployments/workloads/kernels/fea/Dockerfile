# The `fea` kernel (docs/local-platform.md § kernels, docs/engineering.md § studies): a STEP and a study
# → Gmsh mesh → CalculiX deck → solve → results and the credibility checks of one mesh level. Its `quadmesh` op: a STEP
# → Gmsh's quasi-structured quads → OBJ and GLB (quad.py; docs/formats.md § the quad mesh export).
#
# BUILD CONTEXT = this folder (its Python files are the whole kernel):
#   docker build -t commandagi-fea deployments/workloads/kernels/fea
# The local host builds it with `commandagi fea install` and runs it on loopback (packages/runtime/local-host/fea.mjs).
#
# Ubuntu 24.04, not Debian: Debian 13 has no calculix-ccx for arm64 (checked with apt-cache policy, 2026-10-14).
#
# CalculiX is built here with two equation solvers (CORE-37). PaStiX, multithreaded, solves a level on every core when
# its memory fits; SPOOLES, on one thread, solves the levels it does not (fea.py, choose_solver): PaStiX factors ccx's
# matrix as LU and needs about 1.5 times SPOOLES's memory on a 2-million-node level. SPOOLES is built without its
# threads (USE_MT): on several it gives wrong answers (docs/research/engineering-agents.md § 2026-10-21). PaStiX is
# PaStiX4CalculiX (the fork ccx's pastix.c calls) in its branch that builds without CUDA, on its own thread scheduler:
# no PaRSEC, StarPU, CUDA or MPI. The recipe follows R. F. Smith's (github.com/rsmith-nl/calculix-build-pastix).
# Integers are 8 bytes: the factor of a 2-million-node level has more than 2^31 entries. OpenBLAS is serial (PaStiX
# runs the threads) with locking, as that recipe found PaStiX needs for right answers.
#
# Licences (each program runs as its own process on files, or is a library of that process; nothing of them is linked
# into CommandAGI's code, FSF GPL FAQ "mere aggregation"):
#   CalculiX ccx 2.23   GPL-2.0-or-later  http://www.dhondt.de/ccx_2.23.src.tar.bz2
#   PaStiX4CalculiX     CeCILL-C          github.com/Kabbone/PaStiX4CalculiX, branch cudaless (LGPL-like)
#   Scotch 6.1.3        CeCILL-C          gitlab.inria.fr/scotch/scotch
#   OpenBLAS 0.3.28     BSD-3-Clause      github.com/OpenMathLib/OpenBLAS
#   SPOOLES 2.2         public domain     netlib.org/linalg/spooles
#   ARPACK-NG 3.9.1     BSD-3-Clause      github.com/opencollab/arpack-ng (ccx links it; this kernel runs no eigenvalue step)
#   hwloc               BSD-3-Clause      Ubuntu's libhwloc
#   Gmsh 4.12.1         GPL-2.0-or-later  Ubuntu's python3-gmsh; GPL with linking exceptions (Gmsh's LICENSE.txt). The
#                                         solve and the quad mesh export (quad.py, run as a process of its own) call it
#                                         in the kernel's own Python, never in CommandAGI's code
# Not used: PARDISO (Panua's has a paid licence; oneMKL's runs on x86 only, and this kernel also runs on arm64).
# The sources of PaStiX, SPOOLES and ccx, fetched and patched on the builder's own CPU: an amd64 image built on an
# arm64 machine runs this stage natively. Under QEMU's amd64 emulation grep, sed and tar crashed at random ("QEMU
# internal SIGSEGV", 2026-11-12) and left a patch half done; only the compilers run emulated.
FROM --platform=$BUILDPLATFORM ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b AS sources
# Ubuntu from APT_MIRROR when the build names one (Cloud Build: the archive in Google's network, docs/deploy.md
# § container images, "apt"), every fetch tried 5 times, and the index read in the same step that installs.
ARG APT_MIRROR=
RUN for f in /etc/apt/sources.list /etc/apt/sources.list.d/ubuntu.sources; do if [ -n "$APT_MIRROR" ] && [ -f "$f" ]; then \
      sed -i -e "s|http://archive.ubuntu.com/ubuntu|$APT_MIRROR|g" -e "s|http://security.ubuntu.com/ubuntu|$APT_MIRROR|g" "$f"; fi; done \
 && echo 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/80-retries \
 && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends curl ca-certificates bzip2 perl \
 && rm -rf /var/lib/apt/lists/*
# PaStiX. Its code generators were written for Python 2: Python 3.12 has no `imp` and refuses some of their patterns, whose
# "Bad replacement pair" lines then land in CMake's dependency lists. Tests and examples are not built.
RUN mkdir -p /src/pastix && cd /src \
 && curl -fsSL -o pastix.tar.gz https://codeload.github.com/Kabbone/PaStiX4CalculiX/tar.gz/1b15d792bdf5c6ac4e89e377766668f225b5a4d4 \
 && echo "eedbc893bfc3d335e04d6c62f65b757c2fa74778252a6770f7d6ee807a46fa6b  pastix.tar.gz" | sha256sum -c - \
 && tar xzf pastix.tar.gz -C pastix --strip-components=1 && rm pastix.tar.gz && cd pastix \
 && for f in $(grep -rl --include='*.py' -e '^import imp' -e 'Bad replacement pair' .); do \
      sed -i -e '/^import imp;\?$/d' -e "s/print('Bad replacement pair/pass  # print('Bad replacement pair/" "$f"; done \
 && ! grep -rq --include='*.py' '^import imp' . \
 && sed -i -e 's/^add_subdirectory(example)/#&/' -e 's/^add_subdirectory(test)/#&/' -e 's/^add_subdirectory(docs)/#&/' CMakeLists.txt \
 && sed -i -e '/^#if defined(PASTIX_WITH_CUDA)/,/^#endif/{/#include <cblas.h>/d}' -e 's/^#include <lapacke.h>/#include <cblas.h>\n#include <lapacke.h>/' spm/src/spm.c
# SPOOLES 2.2 (its patches: below, where it is built).
RUN cd /src && curl -fsSL -o spooles.tgz https://www.netlib.org/linalg/spooles/spooles.2.2.tgz \
 && echo "a84559a0e987a1e423055ef4fdf3035d55b65bbe4bf915efaa1a35bef7f8c5dd  spooles.tgz" | sha256sum -c - \
 && mkdir spooles && tar xzf spooles.tgz -C spooles && rm spooles.tgz && cd spooles \
 && sed -i -e 's|^  CC = /usr/lang-4.0/bin/cc|  CC = gcc|' -e 's|^  OPTLEVEL = -O$|  OPTLEVEL = -O2|' Make.inc \
 && sed -i 's/drawTree\.c/draw.c/' Tree/src/makeGlobalLib \
 && sed -i 's/^loc  = (loc1\*loc2) % hashtable->nlist ;/loc  = (int) ((long) loc1 * loc2 % hashtable->nlist) ;/' I2Ohash/src/util.c \
 && test "$(grep -c '(long) loc1 \* loc2' I2Ohash/src/util.c)" = 3
# CalculiX ccx 2.23. pastix.c names a field only the CUDA build has. date.pl writes the build's date into its sources.
# The iterative solver (`ITERATIVE CHOLESKY`) stops when its largest residual is 0.005 of the mean load
# (pcgsolver.c, `c1`): on the Sip Waterer's case body at 740,619 nodes that left |K u - f| at 9.0e-4 of |f| and the
# displacement 35% short, and the kernel's residual and equilibrium checks failed the level (2026-11-12, Cloudflare's
# standard-4). 1e-5 here.
RUN cd /src && curl -fsSL -o ccx.tar.bz2 http://www.dhondt.de/ccx_2.23.src.tar.bz2 \
 && echo "9c88385c10fb04f5dc6c4e98027a51bebdd8aee3920e05190d6c1dd08357d6e7  ccx.tar.bz2" | sha256sum -c - \
 && tar xjf ccx.tar.bz2 && rm ccx.tar.bz2 && cd CalculiX/ccx_2.23/src \
 && sed -i '/spm->values == spm->valuesGPU/d' pastix.c \
 && sed -i 's/c1=0\.005,/c1=1.e-5,/' pcgsolver.c && test "$(grep -c 'c1=1.e-5,' pcgsolver.c)" = 2 \
 && ./date.pl

FROM ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b AS ccx

# Ubuntu from APT_MIRROR when the build names one (Cloud Build: the archive in Google's network, docs/deploy.md
# § container images, "apt"), every fetch tried 5 times, and the index read in the same step that installs.
ARG APT_MIRROR=
RUN for f in /etc/apt/sources.list /etc/apt/sources.list.d/ubuntu.sources; do if [ -n "$APT_MIRROR" ] && [ -f "$f" ]; then \
      sed -i -e "s|http://archive.ubuntu.com/ubuntu|$APT_MIRROR|g" -e "s|http://security.ubuntu.com/ubuntu|$APT_MIRROR|g" "$f"; fi; done \
 && echo 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/80-retries \
 && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends build-essential gfortran cmake python3 \
      curl ca-certificates bzip2 flex bison perl zlib1g-dev pkg-config libhwloc-dev \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /build

# OpenBLAS: 64-bit integers, one thread, locking. DYNAMIC_ARCH: the image runs on any CPU of its architecture. The
# shared library is for the link tests of PaStiX's CMake only: ccx links the static one.
RUN curl -fsSL -o openblas.tar.gz https://github.com/OpenMathLib/OpenBLAS/releases/download/v0.3.28/OpenBLAS-0.3.28.tar.gz \
 && echo "f1003466ad074e9b0c8d421a204121100b0751c96fc6fcf3d1456bd12f8a00a1  openblas.tar.gz" | sha256sum -c - \
 && tar xzf openblas.tar.gz && cd OpenBLAS-0.3.28 \
 && make -j"$(nproc)" INTERFACE64=1 BINARY=64 USE_THREAD=0 USE_OPENMP=0 USE_LOCKING=1 DYNAMIC_ARCH=1 > /dev/null \
 && make PREFIX=/opt/openblas INTERFACE64=1 BINARY=64 USE_THREAD=0 USE_OPENMP=0 USE_LOCKING=1 DYNAMIC_ARCH=1 install > /dev/null \
 && cp /opt/openblas/lib/pkgconfig/openblas64.pc /opt/openblas/lib/pkgconfig/openblas.pc

# Scotch: 64-bit integers, one thread and a fixed seed, so a matrix gets the same ordering every time. Not fortified:
# its arrays are based at 1 by moving the pointer before the allocation, which _FORTIFY_SOURCE=3 stops as an overflow.
RUN curl -fsSL -o scotch.tar.gz https://gitlab.inria.fr/scotch/scotch/-/archive/v6.1.3/scotch-v6.1.3.tar.gz \
 && echo "4e54f056199e6c23d46581d448fcfe2285987e5554a0aa527f7931684ef2809e  scotch.tar.gz" | sha256sum -c - \
 && tar xzf scotch.tar.gz && cd scotch-v6.1.3/src \
 && sed -e 's/^CFLAGS.*/CFLAGS = -O3 -U_FORTIFY_SOURCE -fPIC -DCOMMON_FILE_COMPRESS_GZ -DCOMMON_RANDOM_FIXED_SEED -DSCOTCH_RENAME -Drestrict=__restrict -DINTSIZE64 -DIDXSIZE64/' \
         -e 's/^LDFLAGS.*/LDFLAGS = -lz -lm -lrt -pthread/' Make.inc/Makefile.inc.x86-64_pc_linux2 > Makefile.inc \
 && make -j"$(nproc)" scotch > /dev/null && (make prefix=/opt/scotch install > /dev/null 2>&1 || true) \
 && test -f /opt/scotch/lib/libscotch.a

RUN curl -fsSL -o arpack.tar.gz https://github.com/opencollab/arpack-ng/archive/refs/tags/3.9.1.tar.gz \
 && echo "f6641deb07fa69165b7815de9008af3ea47eb39b2bb97521fbf74c97aba6e844  arpack.tar.gz" | sha256sum -c - \
 && tar xzf arpack.tar.gz && mkdir arpack-ng-3.9.1/build && cd arpack-ng-3.9.1/build \
 && cmake .. -DCMAKE_INSTALL_PREFIX=/opt/arpack -DCMAKE_INSTALL_LIBDIR=lib -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
      -DINTERFACE64=ON -DMPI=OFF -DICB=OFF -DEXAMPLES=OFF -DTESTS=OFF \
      -DBLAS_LIBRARIES=/opt/openblas/lib/libopenblas.a -DLAPACK_LIBRARIES=/opt/openblas/lib/libopenblas.a > /dev/null \
 && make -j"$(nproc)" > /dev/null && make install > /dev/null

# PaStiX, from its patched source. Its own cblas.h declares 32-bit integers; the OpenBLAS above takes 64-bit ones, so
# OpenBLAS's header replaces it.
COPY --from=sources /src/pastix /build/pastix
RUN cd pastix \
 && cp /opt/openblas/include/cblas.h include/cblas.h && cp /opt/openblas/include/cblas.h spm/include/cblas.h \
 && mkdir build && cd build \
 && PKG_CONFIG_PATH=/opt/openblas/lib/pkgconfig cmake .. -Wno-dev -DCMAKE_INSTALL_PREFIX=/opt/pastix -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF -DPASTIX_INT64=ON -DPASTIX_ORDERING_SCOTCH=ON -DSCOTCH_DIR=/opt/scotch -DPASTIX_ORDERING_METIS=OFF \
      -DPASTIX_WITH_PARSEC=OFF -DPASTIX_WITH_STARPU=OFF -DPASTIX_WITH_CUDA=OFF -DPASTIX_WITH_MPI=OFF -DPASTIX_WITH_FORTRAN=OFF \
      -DCMAKE_PREFIX_PATH=/opt/openblas -DBLAS_DIR=/opt/openblas -DCBLAS_DIR=/opt/openblas -DLAPACK_DIR=/opt/openblas \
      -DLAPACKE_DIR=/opt/openblas -DBLA_VENDOR=Open \
      -DCMAKE_C_FLAGS='-fopenmp -Wno-unused-parameter -DLAPACK_ILP64 -I/opt/openblas/include' > /dev/null \
 && make -j"$(nproc)" > /dev/null && make install > /dev/null

# SPOOLES 2.2, serial: ccx is built without USE_MT, so SPOOLES can never run on several threads (it gives wrong
# answers there). It solves the levels PaStiX has not the memory for (fea.py, choose_solver). Its hash of (row,
# column) pairs overflows an int on a large level and crashes; Debian's I2Ohash-64bit.patch, in one line, fixes it.
COPY --from=sources /src/spooles /opt/spooles
RUN cd /opt/spooles && make global > /dev/null 2>&1 && test -f spooles.a

# ccx with PaStiX, SPOOLES and ARPACK, 8-byte integers. pastix.c names a field only the CUDA build has.
COPY --from=sources /src/CalculiX /build/CalculiX
RUN cd CalculiX/ccx_2.23/src \
 && make -j"$(nproc)" -f Makefile_i8 ccx_2.23.a \
      CFLAGS='-O2 -fopenmp -I/opt/spooles -I/opt/pastix/include -I/opt/openblas/include -DARCH="Linux" -DSPOOLES -DARPACK -DMATRIXSTORAGE -DINTSIZE64 -DPASTIX -Wno-incompatible-pointer-types' \
      FFLAGS='-O2 -fopenmp -cpp -fdefault-integer-8 -std=legacy -fallow-argument-mismatch' > /dev/null \
 && gcc -O2 -fopenmp -I/opt/spooles -I/opt/pastix/include -I/opt/openblas/include -DARCH=Linux -DSPOOLES -DARPACK -DMATRIXSTORAGE -DINTSIZE64 -DPASTIX -c ccx_2.23.c \
 && gfortran -O2 -fopenmp -o /opt/ccx ccx_2.23.o ccx_2.23.a /opt/spooles/spooles.a -L/opt/pastix/lib -L/opt/scotch/lib -L/opt/arpack/lib \
      -larpack -lpastix -lpastix_kernels -lspm -lhwloc -lscotch -lscotcherrexit /opt/openblas/lib/libopenblas.a \
      -lgomp -lstdc++ -lz -lpthread -lrt -lm \
 && strip /opt/ccx

FROM ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b

# Ubuntu from APT_MIRROR when the build names one (Cloud Build: the archive in Google's network, docs/deploy.md
# § container images, "apt"), every fetch tried 5 times, and the index read in the same step that installs.
ARG APT_MIRROR=
RUN for f in /etc/apt/sources.list /etc/apt/sources.list.d/ubuntu.sources; do if [ -n "$APT_MIRROR" ] && [ -f "$f" ]; then \
      sed -i -e "s|http://archive.ubuntu.com/ubuntu|$APT_MIRROR|g" -e "s|http://security.ubuntu.com/ubuntu|$APT_MIRROR|g" "$f"; fi; done \
 && echo 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/80-retries \
 && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends python3-gmsh python3-numpy \
      libhwloc15 libgfortran5 libgomp1 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=ccx /opt/ccx /usr/local/bin/ccx

WORKDIR /app
COPY *.py /app/

ENV PORT=8094 \
    PYTHONUNBUFFERED=1
EXPOSE 8094

# The image proves itself when it is built: the cantilever of the spike against Timoshenko, through the same code the
# service runs. A build whose solver gives a wrong answer is a red build, not a container that answers.
RUN python3 -I selfcheck.py

CMD ["python3", "-I", "main.py"]

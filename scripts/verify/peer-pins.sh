# Consumer peers whose major decides which API the generated code calls. Sourced by
# scripts/verify-packed.sh and scripts/runtime-compat.sh, so every throwaway install takes the same
# versions.
#
# Each is held to the major the generators emit for. Left at `latest`, a new major of any of them
# turns its release day into a failure on whichever pull request runs next, whatever that pull
# request changed, and the nightly is the job that exists to report an upstream move.
# @effect/platform is held with effect because its own peer range ties it to effect 3.
#
# Each default can be overridden from the environment, the same way DRIZZLE_0_4X and DRIZZLE_V1 are.
EFFECT_SPEC="${EFFECT_SPEC:-effect@^3.22.1}"
EFFECT_PLATFORM_SPEC="${EFFECT_PLATFORM_SPEC:-@effect/platform@^0.97.1}"
FAST_CHECK_SPEC="${FAST_CHECK_SPEC:-fast-check@^4.9.0}"
ARKTYPE_SPEC="${ARKTYPE_SPEC:-arktype@^2.1.0}"

# The newer majors the effect, fast-check and arktype generators also write for, which the next-majors stage
# installs into a second project. The nightly sets all three to `latest`, so the next major after these
# surfaces there rather than on a pull request.
EFFECT_NEXT_SPEC="${EFFECT_NEXT_SPEC:-effect@^4.2.2}"
FAST_CHECK_NEXT_SPEC="${FAST_CHECK_NEXT_SPEC:-fast-check@^5.0.1}"
ARKTYPE_NEXT_SPEC="${ARKTYPE_NEXT_SPEC:-arktype@^3.0.11}"

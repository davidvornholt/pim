# pim, compiled the same way as `bun run install:user`, with its agent skills
# in share/pim/skills/<skill>/SKILL.md.
{
  bun,
  callPackage,
  lastModifiedDate,
  lib,
  stdenvNoCC,
}:
let
  pname = "pim";
  # pim has no releases, so the version is the date of the commit, taken from
  # the flake's lastModifiedDate (YYYYMMDDHHMMSS).
  datePart = start: length: builtins.substring start length lastModifiedDate;
  version = "0-unstable-${datePart 0 4}-${datePart 4 2}-${datePart 6 2}";
  # The files git doesn't ignore; package-source.nix says what that protects.
  src = import ./package-source.nix { inherit lib; } ../.;
  skills = builtins.attrNames (
    lib.filterAttrs (_name: type: type == "directory") (builtins.readDir ../apps/cli/skills)
  );
  # The CLI's runtime dependencies only; the compiled binary bundles them.
  nodeModules = callPackage ./bun-lock-deps.nix {
    inherit bun src;
    name = "${pname}-node-modules";
  };
in
stdenvNoCC.mkDerivation {
  inherit pname version src;
  nativeBuildInputs = [ bun ];
  dontConfigure = true;
  buildPhase = ''
    runHook preBuild
    export HOME=$TMPDIR
    cp -r --no-preserve=mode ${nodeModules}/. .
    cd apps/cli
    bun build --compile src/app/cli.ts --outfile dist/pim
    runHook postBuild
  '';
  installPhase = ''
    runHook preInstall
    install -Dm755 dist/pim "$out/bin/pim"
    for skill in ${lib.escapeShellArgs skills}; do
      install -Dm444 "skills/$skill/SKILL.md" "$out/share/pim/skills/$skill/SKILL.md"
    done
    runHook postInstall
  '';
  # Bun appends the bundled program to its own executable; leave it intact.
  dontStrip = true;
  dontPatchELF = true;
  # The Standards workflow builds this package, so a binary that can't start,
  # or skills installed differently from apps/cli/skills, fail `check`. The
  # comparison reads the skills unfiltered, so it also catches a tracked skill
  # file that a .gitignore line keeps out of src.
  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    HOME=$TMPDIR $out/bin/pim --help >/dev/null
    diff -r ${../apps/cli/skills} "$out/share/${pname}/skills"
    runHook postInstallCheck
  '';

  passthru = { inherit nodeModules skills; };
  meta = {
    description = "Command line interface for mail, calendars, and contacts";
    homepage = "https://github.com/davidvornholt/pim";
    license = lib.licenses.mit;
    platforms = [
      "aarch64-linux"
      "x86_64-linux"
    ];
    mainProgram = "pim";
  };
}

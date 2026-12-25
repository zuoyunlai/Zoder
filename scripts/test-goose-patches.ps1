param(
    [switch]$Full
)

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Clone = Join-Path $Root '.build\goose'

function Test-ShAvailable {
    $command = Get-Command sh -ErrorAction SilentlyContinue
    if (-not $command) { return $false }
    try {
        & $command.Source -c 'exit 0' *> $null
        return $LASTEXITCODE -eq 0
    } catch {
        return $false
    }
}

if (-not (Test-Path (Join-Path $Clone 'Cargo.toml'))) {
    throw "goose clone missing at $Clone; run scripts/build-goose.ps1 first"
}

if ($env:OS -eq 'Windows_NT' -and -not (Test-ShAvailable)) {
    $shDirs = New-Object System.Collections.Generic.List[string]
    $git = Get-Command git -ErrorAction SilentlyContinue
    if ($git) {
        $gitRoot = Split-Path -Parent (Split-Path -Parent $git.Source)
        $shDirs.Add((Join-Path $gitRoot 'usr\bin'))
    }
    if ($env:ProgramFiles) { $shDirs.Add((Join-Path $env:ProgramFiles 'Git\usr\bin')) }
    if (${env:ProgramFiles(x86)}) { $shDirs.Add((Join-Path ${env:ProgramFiles(x86)} 'Git\usr\bin')) }
    if ($env:LOCALAPPDATA) { $shDirs.Add((Join-Path $env:LOCALAPPDATA 'Programs\Git\usr\bin')) }
    foreach ($dir in $shDirs) {
        if (Test-Path -LiteralPath (Join-Path $dir 'sh.exe')) {
            $env:PATH = "$dir;$env:PATH"
            if (Test-ShAvailable) {
                Write-Host "using Git for Windows sh: $dir"
                break
            }
        }
    }
    if (-not (Test-ShAvailable)) {
        throw 'goose hook tests require sh; install Git for Windows or add its usr\bin to PATH'
    }
}

$env:RUSTUP_TOOLCHAIN = 'stable'
$env:CARGO_HTTP_PROXY = ''
$env:CARGO_NET_GIT_FETCH_WITH_CLI = 'true'
$env:GOOSE_DISABLE_KEYRING = '1'
$env:AWS_LC_SYS_PREBUILT_NASM = '1'
# Local mock servers must bypass the Windows system proxy.
$env:NO_PROXY = '127.0.0.1,localhost,::1'
$env:no_proxy = $env:NO_PROXY

Push-Location $Clone
try {
    $Cargo = Join-Path $env:USERPROFILE '.cargo\bin\cargo.exe'
    if (-not (Test-Path $Cargo)) { $Cargo = 'cargo' }

    & $Cargo test -p oi-kit-provider-types --lib
    if ($LASTEXITCODE -ne 0) { throw "provider-types tests failed" }

    $Features = 'acp-http,rustls-tls,system-keyring,bundled-mcp,scheduler,tree-sitter,platform-apps,chat-recall,code-mode'
    & $Cargo check -p goose-cli --no-default-features --features $Features
    if ($LASTEXITCODE -ne 0) { throw "goose-cli check with the release features failed" }

    & $Cargo test -p goose --lib -- developer::shell::tests
    if ($LASTEXITCODE -ne 0) { throw "shell patch tests failed" }

    & $Cargo test -p goose --lib -- developer::edit::tests
    if ($LASTEXITCODE -ne 0) { throw "edit patch tests failed" }

    & $Cargo test -p goose --lib -- developer::section::tests
    if ($LASTEXITCODE -ne 0) { throw "read section tests failed" }

    & $Cargo test -p goose --lib -- acp::server::tool_calls::conversion::tests
    if ($LASTEXITCODE -ne 0) { throw "conversion patch tests failed" }

    & $Cargo test -p goose --lib -- tool_call_labels
    if ($LASTEXITCODE -ne 0) { throw "tool call label language tests failed" }

    & $Cargo test -p goose --lib -- test_tool_call_label_language_capability
    if ($LASTEXITCODE -ne 0) { throw "tool call label language capability tests failed" }

    & $Cargo test -p goose --lib -- tool_capabilities::tests
    if ($LASTEXITCODE -ne 0) { throw "tool capabilities tests failed" }

    & $Cargo test -p goose --lib -- ops_toolcalling::tests
    if ($LASTEXITCODE -ne 0) { throw "tool parse error escalation tests failed" }

    & $Cargo test -p goose --lib --features acp-http -- acp::transport::tests
    if ($LASTEXITCODE -ne 0) { throw "ACP origin policy tests failed" }

    & $Cargo test -p goose --lib -- test_agent_capabilities_advertise_zoder_deep_contract
    if ($LASTEXITCODE -ne 0) { throw "deep contract handshake tests failed" }

    & $Cargo test -p goose --lib -- permission::command_policy
    if ($LASTEXITCODE -ne 0) { throw "command policy tests failed" }

    & $Cargo test -p goose --lib -- permission::command_policy_manager
    if ($LASTEXITCODE -ne 0) { throw "command policy manager tests failed" }

    & $Cargo test -p goose --lib -- permission::permission_inspector
    if ($LASTEXITCODE -ne 0) { throw "command policy inspector tests failed" }

    & $Cargo test -p oi-kit-providers --lib -- declarative_retry_config_is_applied
    if ($LASTEXITCODE -ne 0) { throw "provider reliability tests failed" }

    & $Cargo test -p goose --lib -- disconnected_permission_request_is_left_pending
    if ($LASTEXITCODE -ne 0) { throw "pending approval replay tests failed" }

    & $Cargo test -p goose --lib -- claude_settings_hooks
    if ($LASTEXITCODE -ne 0) { throw "Claude settings hooks tests failed" }

    & $Cargo test -p goose --lib -- merges_project_and_local_claude_settings
    if ($LASTEXITCODE -ne 0) { throw "Claude settings merge tests failed" }

    & $Cargo test -p goose --lib -- hooks::
    if ($LASTEXITCODE -ne 0) { throw "hook runtime tests failed" }

    & $Cargo test -p goose --lib -- hooks_lifecycle
    if ($LASTEXITCODE -ne 0) { throw "hook lifecycle tests failed" }

    & $Cargo test -p goose --lib -- frontmatter
    if ($LASTEXITCODE -ne 0) { throw "frontmatter hook tests failed" }

    & $Cargo test -p oi-kit-agent --lib -- skills::operation::tests
    if ($LASTEXITCODE -ne 0) { throw "skill frontmatter execution tests failed" }

    & $Cargo test -p goose --lib -- skills::tests::frontmatter_fields_are_kept_in_properties
    if ($LASTEXITCODE -ne 0) { throw "skill frontmatter capture tests failed" }

    & $Cargo test -p goose --lib -- skills::tests::writes_known_fields_at_top_level
    if ($LASTEXITCODE -ne 0) { throw "skill frontmatter write tests failed" }

    & $Cargo test -p goose --lib -- skill_slash_command::tests
    if ($LASTEXITCODE -ne 0) { throw "skill slash command visibility tests failed" }

    & $Cargo test -p goose --lib -- agent_memory
    if ($LASTEXITCODE -ne 0) { throw "agent memory tests failed" }

    & $Cargo test -p goose --lib -- agents::skill_tool_policy
    if ($LASTEXITCODE -ne 0) { throw "skill tool policy tests failed" }

    & $Cargo test -p goose --lib -- agents::skill_settings
    if ($LASTEXITCODE -ne 0) { throw "skill model and effort tests failed" }

    & $Cargo test -p goose --lib -- agent_frontmatter_fields_drive_recipe_and_policy
    if ($LASTEXITCODE -ne 0) { throw "agent frontmatter tests failed" }

    & $Cargo test -p goose --lib -- preloads_agent_skills_from_workspace
    if ($LASTEXITCODE -ne 0) { throw "agent skill preload tests failed" }

    & $Cargo test -p goose --lib -- post_compact_hook_fires_with_session_context
    if ($LASTEXITCODE -ne 0) { throw "post compact hook tests failed" }

    & $Cargo test -p goose --lib -- message_display_hook_carries_the_message
    if ($LASTEXITCODE -ne 0) { throw "message display hook tests failed" }

    & $Cargo test -p goose --lib -- post_tool_batch_hook_fires
    if ($LASTEXITCODE -ne 0) { throw "post tool batch hook tests failed" }

    & $Cargo test -p goose --lib -- user_prompt_expansion_hook_fires
    if ($LASTEXITCODE -ne 0) { throw "user prompt expansion hook tests failed" }

    & $Cargo test -p goose --lib -- instructions_loaded_hook_fires_before_inference
    if ($LASTEXITCODE -ne 0) { throw "instructions loaded hook tests failed" }

    & $Cargo test -p goose --lib -- permission_request_hook_carries_the_tool
    if ($LASTEXITCODE -ne 0) { throw "permission request hook tests failed" }

    & $Cargo test -p goose --lib -- elicitation_hooks_fire
    if ($LASTEXITCODE -ne 0) { throw "elicitation hook tests failed" }

    & $Cargo test -p goose --lib -- subagent_worktree
    if ($LASTEXITCODE -ne 0) { throw "subagent worktree tests failed" }

    & $Cargo test -p goose --lib -- resolves_agent_definition_for_forked_skill
    if ($LASTEXITCODE -ne 0) { throw "forked skill agent tests failed" }

    & $Cargo test -p goose --lib -- rejects_invalid_and_unknown_agent_names
    if ($LASTEXITCODE -ne 0) { throw "agent name validation tests failed" }

    & $Cargo test -p oi-kit-agent --lib -- skills::operation::tests::detects_fork_context
    if ($LASTEXITCODE -ne 0) { throw "forked skill tests failed" }

    & $Cargo test -p goose --lib -- project_skill_sources_reject_symlinked_base
    if ($LASTEXITCODE -ne 0) { throw "project skill containment tests failed" }

    & $Cargo test -p goose --lib -- skill_layers_marks_shadowed_entries
    if ($LASTEXITCODE -ne 0) { throw "skill layer tests failed" }

    & $Cargo test -p goose --lib -- plain_stdout_is_context_for_prompt_and_session_start_only
    if ($LASTEXITCODE -ne 0) { throw "hook plain context tests failed" }

    & $Cargo test -p goose --lib -- exit_zero_without_a_decision_allows_even_under_block
    if ($LASTEXITCODE -ne 0) { throw "hook exit-zero tests failed" }

    if ($Full) {
        & $Cargo test -p goose --lib -- --skip gcpauth --skip command_auth --skip claude_code
        if ($LASTEXITCODE -ne 0) { throw "full goose tests failed" }
    }
}
finally {
    Pop-Location
}

Write-Host "goose patch tests passed"

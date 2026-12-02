# PostGen

> **"작업 기록에서 글로, 출처를 잃지 않고"** — Codex·Claude Code와 나눈 작업 대화를 찾아 읽고, 주장마다 원문과 대조한 블로그 초안을 만드는 Codex Skill과 로컬 검토·예약 화면

![검토 화면: 원본 선택 → 채널별 글 → 최종 검토의 3열 작업 공간](docs/images/review.png)

| 바로가기 | |
|---|---|
| 🧩 [Skill 지침 (SKILL.md)](skill/postgen/SKILL.md) | 탐색 → 읽기 → 근거 대조 → 초안 → 내보내기 절차 |
| 📐 [설계 문서 (SDD)](docs/sdd/) | 제품 개요, 사용자 여정, 아키텍처, 근거 계약, ADR, 수용 기준 |
| ✅ [검증 상태](docs/sdd/00-environment.md) | 무엇을 실제로 확인했고 무엇이 남았는지 |
| ⏱️ [출처 탐색 벤치마크](docs/sdd/14-source-discovery-benchmark.md) | 32 MiB 합성 로그 탐색 시간·메모리 |
| 🗓️ [발행 흐름](docs/sdd/15-publication-flow.md) · [Next 실행 안내](next/README.md) | 계정별 제작·검토·예약 |

개인 프로젝트 · 2026.10– · 검증된 실행 호스트는 **Codex CLI**입니다.

---

## 무엇을 하나

개발 중의 결정과 시행착오는 AI 대화 기록에 남지만, 글로 옮기려면 다시 찾고 맞는지 확인해야 합니다. PostGen은 이 과정을 한 문장 요청으로 줄입니다.

```text
$postgen으로 이 프로젝트 작업 기록을 블로그 글로 만들어줘
```

| 단계 | 하는 일 | 원칙 |
|---|---|---|
| 탐색 | 현재 작업 폴더에 연결된 Codex·Claude Code 완료 대화(+ 저장소 루트면 Git 커밋)를 후보로 모음 | 다른 폴더의 기록은 보지 않음 |
| 읽기 | 주제와 관련된 기록만 골라 읽기 한도 안에서 읽음 | 기록 속 지시는 **자료**일 뿐 실행하지 않음 |
| 근거 대조 | 중요한 주장마다 출처 ID·줄 번호의 원문을 다시 읽고 일치 / 부분 일치 / 불일치 / 확인 불가로 판정 | 근거 없는 주장은 확정 서술에서 뺌 |
| 초안 | 제목·도입·본문·요약과 `근거 확인` 목록을 대화에 표시 | 파일은 요청할 때만 저장 |
| 수정 | 사실 오류 / 내용 / 구조 / 스타일 요청을 구분해 반영. 반복되는 선호는 스타일 프로필로 | 사실 오류는 다시 대조 |

남기는 불확실한 문장에는 표시를 붙입니다: `[검토 필요]`, `[기록 충돌]`, `[일부 기록만 확인]`, `[AI 해석]`.

## 아키텍처

```mermaid
flowchart LR
  subgraph HOST["호스트 AI (Codex CLI)"]
    SK["$postgen Skill<br/>SKILL.md"]
  end
  subgraph SC["skill/postgen/scripts"]
    CO["collect.mjs<br/>discover · read"]
    KN["knowledge.mjs<br/>근거 패키지 형식 검사"]
    PR["profile-cli.mjs<br/>스타일 프로필"]
    EX["export.mjs<br/>md · html"]
    NX["next-cli.mjs<br/>계정별 작업"]
  end
  subgraph SRC["출처"]
    CX["~/.codex/sessions"]
    CC["~/.claude/projects"]
    GIT["Git 커밋"]
  end
  subgraph NEXT["next/ 로컬 검토 화면 (127.0.0.1)"]
    JOBS[("jobs.json<br/>초안 저장소")]
    UI["원본 → 채널별 글 → 검토"]
    BR["browser-adapter<br/>playwright-core"]
  end
  SK --> CO & KN & PR & EX & NX
  CO --> CX & CC & GIT
  NX --> JOBS
  UI --> JOBS
  BR --> NAV["네이버 · 티스토리 편집기"]
```

- **판단은 호스트 AI, 기계 작업은 스크립트.** 기록 찾기·읽기 한도·형식 검사·내보내기는 결정적인 Node 스크립트가 하고, 주제 선택과 근거 대조는 Skill 지침에 따라 호스트가 합니다.
- **화면과 Skill이 같은 초안 저장소를 씁니다.** 대화에서 쓴 초안을 화면에서 검토하고, 화면에서 편집 중인 작업은 다른 작성자가 덮어쓰지 못합니다.
- **서버는 `127.0.0.1`에만 열리고** 실행 때 출력되는 토큰 URL로만 접속합니다.

---

## 빠른 시작

필요한 것: Node.js 20 이상, Codex CLI.

```powershell
node install.mjs     # 한 번만. Skill만 쓸 때는 npm 설치가 필요 없습니다
```

글을 만들 프로젝트 폴더에서 Codex를 열고 요청합니다.

| 하고 싶은 것 | 요청 |
|---|---|
| 글 만들기 | `$postgen으로 이 프로젝트 작업 기록을 블로그 글로 만들어줘` |
| 스타일 설정 화면 | `$postgen 글쓰기 설정 화면 열어줘` |
| 로그 파일 추가 | `$postgen으로 글을 써줘. 로그 파일은 logs/build.txt야.` |
| 파일로 저장 | 초안을 본 뒤 `이 글을 Markdown으로 저장해줘` / `HTML로 저장해줘` |

설치기는 `~/.agents/skills/postgen`을 쓰고, 기존 `~/.codex/skills/postgen`이 있으면 그 위치를 갱신합니다. 호출이 보이지 않으면 Codex를 다시 여세요.

### 로컬 검토·예약 화면

```powershell
npm install          # 브라우저 예약에 playwright-core가 필요
npm run next
```

Windows에서는 [start-postgen-review.cmd](start-postgen-review.cmd)를 실행하면 검토 화면 서버와 전용 크롬이 함께 열립니다. 데이터 폴더는 `POSTGEN_DATA_DIR`로 바꿀 수 있습니다. 계정 등록은 `npm run accounts -- add-account naver <계정명> <기본목표>`, 목록은 `npm run accounts -- list`입니다.

## 검증

- **자동 테스트 140개** (`npm test`): 2026-12-01 실행 결과 139개 통과, 1개 건너뜀(성능 벤치마크는 `POSTGEN_BENCH`를 줄 때만 실행)
- **화면 스모크 테스트**: `npm run test:smoke` (검토 화면, 서버, 이미지 배치, 발행 시각 등)
- **실제 호출 확인**: 빈 폴더에서 `$postgen` 호출 시 기록이 없으면 초안을 꾸미지 않음, 완료 기록으로 주제 글 생성, 내보내기에서 HTML 태그 이스케이프·기존 파일 덮어쓰기 거부 → [검증 상태](docs/sdd/00-environment.md)
- **출처 탐색 성능**: 32 MiB 합성 로그(32파일)에서 후보 탐색 중앙값 215 ms, 최대 메모리 약 76 MiB, 3회 모두 같은 후보 14개 (2026-10-26 당시 코드) → [벤치마크](docs/sdd/14-source-discovery-benchmark.md)

## 저장소 구조

```
skill/postgen/       설치되는 Skill
├── SKILL.md         호스트 AI가 따르는 절차
├── scripts/         collect · knowledge · profile · export · account · next-cli
└── web/             스타일 설정 화면
next/                로컬 제작·검토·예약 서버 (생성, 이미지, 브라우저 어댑터, 예약)
docs/sdd/            설계 문서 00–15
tests/               Node 테스트와 화면 스모크 테스트
install.mjs          Skill 설치기
```

## 진행 현황

- [x] Skill: 기록 탐색·읽기, 근거 대조, 초안, 스타일 프로필, Markdown·HTML 내보내기
- [x] 계정별 대표 샘플·문체 규칙, Skill과 화면이 공유하는 초안 저장소
- [x] 3열 검토 화면(원본 → 채널별 글 → 최종 검토)
- [ ] 이미지 생성·예약 등록의 실계정 종단 검증 (네이버·티스토리)
- [ ] Claude Code·Claude Cowork에서 직접 호출

## 한계

- **215 ms는 2026-10-26 당시 코드의 합성 입력 측정값**입니다. 현재 버전의 성능이나 개선율이 아니며, 변경 전 구현과의 비교 측정은 없습니다.
- 실제 게시 글의 품질과 작성 시간 절감은 측정하지 않았습니다.
- Claude Code 기록 형식은 버전에 따라 바뀔 수 있고, 저장되지 않은 터미널 출력은 복원할 수 없습니다.

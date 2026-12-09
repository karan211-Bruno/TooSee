# TooSee 2.0 (Rust / Tauri v2)

macOS **미리보기(Preview)** 스타일의 PDF·이미지 뷰어 및 주석 편집기를 **Rust + Tauri v2**로 전환한 초경량 버전입니다.

## Electron(1.0) 대비 개선 사항

- **자바스크립트 메인 프로세스 크래시 완전 해결**: Electron `protocol.handle()` 사전 호출 버그를 포함해 Node.js 메인 프로세스를 타입 안전한 Rust 백엔드로 교체했습니다.
- **압도적인 경량화**: 기존 123~260 MB 배포판 → 약 15~20 MB 수준으로 축소, 즉시 실행 및 낮은 메모리 점유.
- **네이티브 Rust 이미지 디코딩**: TIFF(EXIF 회전 포함), JPEG XL(`jxl-oxide`), macOS HEIC/HEIF(`sips`), 인터넷 이미지 URL 다운로드(CORS 우회)를 Rust에서 직접 처리합니다.
- **왼쪽 썸네일 페이지 편집 강화**:
  - 왼쪽 페이지 목록에서 페이지 선택(단일, `⌘/Ctrl+클릭`, `Shift+클릭`, 화살표 이동) 후 **`Delete` / `Backspace` 키로 즉시 삭제**
  - **바탕화면/Finder/탐색기에서 그림 파일을 왼쪽 페이지 목록으로 끌어다 놓기** (원하는 페이지 위치에 바로 삽입)
  - **인터넷(웹 브라우저)에서 그림을 왼쪽 페이지 목록으로 직접 끌어다 놓기**, **`⌘V` / `Ctrl+V` 클립보드 붙여넣기**, 또는 사이드바 **인터넷 그림(URL)** 버튼으로 삽입
  - 복제된 페이지의 개별 회전/뒤집기 충돌 버그 수정 및 macOS 앱 시작 시 파일 연결(`RunEvent::Opened`) 누락 수정

## 빌드 방법

### macOS (Apple Silicon / Intel)
```bash
npm install
npm run build        # 현재 아키텍처 (.app + .dmg)
npm run build:mac    # Apple Silicon + Intel 유니버설 빌드
```

### Windows / Linux
- 각 OS에서 `npm install && npm run build` 실행, 또는
- GitHub 저장소에 푸시 후 `.github/workflows/release.yml` 액션 실행 시 macOS·Windows(NSIS `.exe`)·Linux(`.deb`/AppImage) 패키지가 자동 생성됩니다.

# OSS 데스크톱 앱

[통합 탐지 대시보드](../../deploy/dashboard/README.md)를 `node tools/monitor.cjs local`(로컬 SQLite 모드)로 띄워 Electron 창에서 보여 줍니다. 창을 닫으면 대시보드 서버도 함께 종료됩니다.

## macOS 앱 만들기

```bash
bash tools/desktop/build.sh
```

`node:sqlite`를 지원하는 Node.js가 필요합니다. 스크립트가 하는 일은 다음과 같습니다.

1. Electron을 설치하고 "OSS" 아이콘을 그려 `build/OSS.icns`로 변환합니다.
2. 저장소 경로와 Node.js 경로를 `app-config.json`에 기록합니다. Finder에서 연 앱은 셸의 `PATH`를 모르기 때문입니다.
3. `dist/OSS-darwin-<arch>/OSS.app`을 만들고 ad hoc 서명합니다.
4. 바탕화면에 `OSS.app` 바로가기(심볼릭 링크)를 만듭니다. 같은 이름의 실제 파일이 있으면 건드리지 않습니다.

저장소나 Node.js를 옮기면 다시 빌드하세요.

## 개발 중 실행

```bash
cd tools/desktop && npm install && npm run icon && npm start
```

`AAD_REPO_ROOT`, `AAD_NODE`로 저장소와 Node.js 경로를 바꿀 수 있습니다. DB 경로 등 나머지 환경변수는 `monitor.cjs`와 같습니다.

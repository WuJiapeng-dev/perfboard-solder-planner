/* ==========================================================================
   40 · 启动
   ========================================================================== */

function initApp() {
  loadUiTheme();
  try { exportTheme = localStorage.getItem(EXPORT_KEY) || 'current'; } catch (err) { /* ignore */ }
  setExportTheme(exportTheme);
  const saved = loadSaved();
  if (saved) {
    state = saved;
  } else {
    state = freshState(30, 20);
  }
  try {
    coachDismissed = localStorage.getItem(HINT_KEY) === '1';
  } catch (err) {
    coachDismissed = false;
  }

  syncBoardInputs();
  renderLibrary();
  renderAll();
  renderInspector();
  renderNetList();
  renderBgPanel();
  renderContextBar(true);
  updateCoach();
  updateToolUI();
  syncHistoryUI();
  bindEvents();
  bindTouch();

  // 侧板：窄屏默认收起，桌面按上次选择恢复
  let railOpen = true;
  if (window.innerWidth < 1140) {
    railOpen = false;
  } else {
    try {
      const savedRail = localStorage.getItem(RAIL_KEY);
      if (savedRail === '0') railOpen = false;
    } catch (err) { /* ignore */ }
  }
  toggleSideRail(railOpen);
  syncRailUI();
  applyViewUI();

  setSaveUI(saveStateLabel === 'error' ? 'error' : 'saved');

  // 让画板在首屏完整可见
  requestAnimationFrame(() => fitZoom());
  setTimeout(fitZoom, 160);
  window.addEventListener('load', () => fitZoom());

  // 调试 / 自动化钩子：方便本地验证功能，不参与界面逻辑
  window.__perfboard = {
    get state() { return state; },
    get selection() { return selection; },
    get conflicts() { return conflictList; },
    netColorOf: (name) => netColor(name),
    placeComponent,
    makeLib: (id) => getDef(id),
    autoRoute,
    routeAll,
    get lastRoute() { return routeAll.lastStats || null; },
    findPath,
    traceOccupancy,
    occupiedCellsSet,
    regenerateBoard,
    addManualTrace,
    finishDraftTrace,
    setTool,
    setPadTool(net, mode) {
      tool = 'pad';
      padNet = net || '';
      padMode = mode || 'add';
      placing = null; draft = null; hoverGhost = null; drag = null;
      selection = null;
      updateToolUI();
      renderLibrary();
      renderContextBar(true);
      renderOverlay();
      renderInspector();
    },
    applyPadAt,
    setPadNet,
    deleteSelection,
    rotateSelected,
    undo,
    redo,
    saveNow,
    fitZoom,
    setZoom,
    renderAll,
    clearBoard,
    resetAll,
    testReset(cols = 30, rows = 20) {
      state = freshState(cols, rows);
      selection = null; draft = null; placing = null; highlightNet = null;
      hoverGhost = null; drag = null; tool = 'select'; zoom = 1;
      history.undo.length = 0; history.redo.length = 0;
      try { localStorage.removeItem(STORE_KEY); } catch (err) { /* ignore */ }
      syncBoardInputs(); renderLibrary(); renderAll(); renderInspector();
      renderNetList(); renderBgPanel(); updateCoach(); updateToolUI();
      renderContextBar(true); syncHistoryUI();
      syncRailUI(); applyViewUI();
      fitZoom();
    },
    setSelection(sel) {
      selection = sel || null;
      renderOverlay();
      renderInspector();
      syncHistoryUI();
    },
    setViewMode,
    applyViewUI,
    setSolderColor,
    toggleSolderColor,
    setCompOpacity,
    cycleCompOpacity,
    setSideBg,
    toggleSideRail,
    syncRailUI,
    setUiTheme,
    setBoardTheme,
    setExportTheme,
    boardDocSVG,
    partsCSV,
    buildPrintView,
    addKeepout,
    rerouteNet,
    duplicateSelection,
    copySelection,
    parseClip,
    pasteClip,
    selectAll,
    get zoom() { return zoom; },
    cancelCurrentGesture,
    insertTraceVertex,
    removeTraceVertex,
    exportJSON,
    importJSONFile,
    exportPNG,
    compressImageFile,
    useImageFile
  };
}

initApp();

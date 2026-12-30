module.exports = {
    appId: 'com.panedora.app',
    productName: 'Panedora',
    directories: {
        app: 'dist',
        output: 'release'
    },
    files: ['**/*'],
    win: {
        target: 'nsis',
        icon: 'dist/assets/icon.ico'
    },
    nsis: {
        oneClick: false,
        allowToChangeInstallationDirectory: true,
        installerHeaderIcon: 'dist/assets/icon.ico',
        include: 'scripts/windows-uninstall.nsh'
    },
    mac: {
        target: 'dmg',
        icon: 'dist/assets/icon.icns',
        identity: null,
        hardenedRuntime: false,
        gatekeeperAssess: false
    },
    dmg: {
        writeUpdateInfo: false
    },
    // The static AppImage launcher works without a system libfuse2 package.
    toolsets: {
        appimage: '1.0.3'
    },
    linux: {
        target: ['AppImage', 'deb'],
        syncDesktopName: true,
        // Builder uses the PNG size as the hicolor directory. 2048x2048 isn't a standard entry.
        icon: 'dist/assets/icon-256.png',
        category: 'Audio'
    }
};

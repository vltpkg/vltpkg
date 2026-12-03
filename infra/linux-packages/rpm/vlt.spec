# Built by rpm/build.sh, which stages the files and defines vlt_version,
# vlt_node_min, vlt_root and vlt_files.

Name: vlt
Version: %{vlt_version}
Release: 1
Summary: The vlt package manager
License: BSD-2-Clause-Patent
URL: https://vlt.sh
BuildArch: noarch
# Fedora's nodejs has epoch 1. Without it the requirement is read as epoch 0,
# which every Fedora nodejs satisfies, however old.
Requires: nodejs >= 1:%{vlt_node_min}
# The files are bundled JavaScript: nothing to generate dependencies from,
# strip or byte-compile.
AutoReqProv: no
%global debug_package %{nil}
%global __os_install_post %{nil}

%description
vlt installs, runs and publishes JavaScript packages.

%install
cp -a %{vlt_root}/. %{buildroot}/

%files -f %{vlt_files}

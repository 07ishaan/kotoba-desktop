import sys
import os
import tempfile
from types import SimpleNamespace
import unittest
import venv
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import manage


class EnvironmentResumeTests(unittest.TestCase):
    def test_reuses_existing_environment(self):
        with tempfile.TemporaryDirectory() as directory:
            env = Path(directory) / ".venv"
            venv.EnvBuilder(with_pip=False).create(env)
            kept = env / "kept-package"
            kept.write_text("existing", encoding="utf-8")
            with patch.object(manage, "uv_executable", return_value=Path("uv")):
                manage.create_environment(env)
            self.assertEqual(kept.read_text(encoding="utf-8"), "existing")

    def test_preserves_invalid_environment_before_recreating(self):
        with tempfile.TemporaryDirectory() as directory:
            env = Path(directory) / ".venv"
            env.mkdir()
            (env / "partial").write_text("existing", encoding="utf-8")
            with patch.object(manage, "uv_executable", return_value=Path("uv")), \
                 patch.object(manage.subprocess, "run") as run:
                run.return_value.returncode = 0
                manage.create_environment(env)
            backups = list(Path(directory).glob(".venv-incomplete-*"))
            self.assertEqual(len(backups), 1)
            self.assertTrue((backups[0] / "partial").is_file())

    def test_uv_download_tuning_respects_user_settings(self):
        with patch.object(manage, "uv_executable", return_value=Path("uv")), \
             patch.dict(os.environ, {"UV_CONCURRENT_DOWNLOADS": "12"}), \
             patch.object(manage.subprocess, "run") as run:
            manage.install_packages(Path("python"), "example")
        env = run.call_args.kwargs["env"]
        self.assertEqual(env["UV_CONCURRENT_DOWNLOADS"], "12")
        self.assertIn("UV_CONCURRENT_INSTALLS", env)

    def test_cuda_is_installed_before_requirements(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(manage, "environment", return_value=Path(directory)), \
             patch.object(manage, "executable", return_value=Path("python")), \
             patch.object(manage, "create_environment"), \
             patch.object(manage, "stop_stale_windows_worker"), \
             patch.object(manage, "nvidia_available", return_value=True), \
             patch.object(manage, "uv_executable", return_value=Path("uv")), \
             patch.object(manage, "install_packages") as install, \
             patch.object(manage.subprocess, "run"), \
             patch.object(manage.sys, "version_info", SimpleNamespace(major=3, minor=11)):
            self.assertEqual(manage.install("qwen"), 0)
        calls = [call.args for call in install.call_args_list]
        cuda_index = next(i for i, args in enumerate(calls) if "--torch-backend" in args)
        requirements_index = next(i for i, args in enumerate(calls) if "-r" in args)
        self.assertLess(cuda_index, requirements_index)


if __name__ == "__main__":
    unittest.main()

"""Run with the Qwen worker interpreter. No model weights needed."""
import unittest
from unittest.mock import Mock

try:
    from workers.qwen import app
except ModuleNotFoundError as exc:
    raise unittest.SkipTest(f"Requires the Qwen environment ({exc.name})") from exc


class BaseTests(unittest.TestCase):
    def test_retry_preserves_prompt_and_decoding(self):
        prompt = object()
        good = [app.np.ones(24000)]
        generate = Mock(side_effect=[([app.np.zeros(24000)], 24000), (good, 24000)])
        result, _ = app.generate_base(generate, "Hello", "English", {"voice_clone_prompt": prompt})
        self.assertIs(result, good)
        self.assertEqual(generate.call_count, 2)
        for call in generate.call_args_list:
            self.assertIs(call.kwargs["voice_clone_prompt"], prompt)
            self.assertFalse(call.kwargs["do_sample"])
            self.assertFalse(call.kwargs["subtalker_dosample"])
            self.assertLess(call.kwargs["max_new_tokens"], 2048)

    def test_invalid_decodes_stop_after_retry(self):
        for invalid in ([], [app.np.full(24000, app.np.nan)], [app.np.ones(24000*25)]):
            generate = Mock(return_value=(invalid, 24000))
            with self.assertRaises(RuntimeError):
                app.generate_base(generate, "Hello", "English", {})
            self.assertEqual(generate.call_count, 2)

    def test_custom_and_design_preserve_punctuation_and_user_direction(self):
        from unittest.mock import patch
        text = "Test\u3002"
        for engine, kind in app.MODEL_TYPES.items():
            if kind not in ("custom", "design"):
                continue
            for direction in ("", "Quiet and measured"):
                generate = Mock(return_value=([app.np.ones(2400)], 24000))
                with patch.object(app, "load_model", return_value=(object(), kind)), \
                     patch.object(app, "checked_method", return_value=generate):
                    app.synthesize(app.SynthesisRequest(engine=engine, text=text, instruct=direction))
                kwargs = generate.call_args.kwargs
                self.assertEqual(kwargs["text"], text)
                default = None if kind == "custom" else "Natural conversational voice with a steady pace."
                self.assertEqual(kwargs["instruct"], direction or default)


class SilenceTests(unittest.TestCase):
    def test_internal_pause_and_quiet_final_syllable_survive(self):
        np = app.np
        audio = np.r_[np.ones(400), np.zeros(2000), np.full(300, .002), np.zeros(5000)]
        trimmed = app.trim_quiet_tail(audio, 1000)
        np.testing.assert_array_equal(trimmed, audio[:2900])
        self.assertIs(app.trim_quiet_tail(trimmed, 1000), trimmed)

    def test_only_repeated_silent_frames_trigger_end_token(self):
        from types import SimpleNamespace
        torch = app.torch
        talker = torch.nn.Identity()
        talker.config = SimpleNamespace(codec_eos_token_id=7)
        decode = Mock()
        active = SimpleNamespace(model=SimpleNamespace(
            talker=talker, speech_tokenizer=SimpleNamespace(decode=decode)))
        np = app.np
        quiet = np.r_[np.ones(1200), np.zeros(1000)]
        for signal, repeated, stop in [(quiet, True, True), (quiet, False, False),
                                        (np.ones(2200), True, False), (np.zeros(2200), True, False)]:
            decode.return_value = ([signal], 1000)
            with app.stop_silent_loop(active):
                for i in range(28):
                    frame = torch.tensor([[1 if repeated else i, 0]])
                    result = talker(SimpleNamespace(hidden_states=(None, frame),
                                                    logits=torch.zeros(1, 1, 8)))
                self.assertEqual(result.logits.argmax().item() == 7, stop)
            self.assertFalse(talker._forward_hooks)

const PERSONALITY: &str = include_str!("../../prompts/personality.md");
const SYSTEM: &str = include_str!("../../prompts/system.md");
const REFERENCES: &str = include_str!("../../prompts/references.md");

pub fn system(with_sources: bool) -> String {
    let mut prompt = format!("{}\n{}", PERSONALITY.trim(), SYSTEM.trim());
    if with_sources {
        prompt.push('\n');
        prompt.push_str(REFERENCES.trim());
    }
    prompt
}
